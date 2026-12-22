import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

// Fixed clock: 22 Dec 2026 at 12:00:00 IST (06:30:00 UTC).
const TODAY_NOON_IST = new Date('2026-12-22T12:00:00.000+05:30');

function createTestDb() {
  const db = openDb(':memory:');
  migrate(db);
  return db;
}

async function startAppOnDb(db, { clock }) {
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 0 }), clock });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = 'GET', body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  return { request, close: () => new Promise((r) => server.close(r)) };
}

function insertLead(db, { name, email, createdAtIst, team = 'sales' }) {
  const createdAtUtc = new Date(createdAtIst).toISOString();
  db.prepare(
    'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(name, email, `Synthetic enquiry from ${name}`, team, createdAtUtc);
}

async function withTimezone(tz, fn) {
  const previousTz = process.env.TZ;
  process.env.TZ = tz;
  try {
    return await fn();
  } finally {
    if (previousTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previousTz;
    }
  }
}

test('counts existing leads for today from the database on startup', async () => {
  const db = createTestDb();
  insertLead(db, { name: 'Today 1', email: 't1@test.example', createdAtIst: '2026-12-22T09:00:00.000+05:30' });
  insertLead(db, { name: 'Today 2', email: 't2@test.example', createdAtIst: '2026-12-22T10:15:00.000+05:30' });
  insertLead(db, { name: 'Today 3', email: 't3@test.example', createdAtIst: '2026-12-22T11:45:00.000+05:30' });

  const app = await startAppOnDb(db, { clock: () => TODAY_NOON_IST });
  try {
    const res = await app.request('/api/stats');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { leadsToday: 3 });
  } finally {
    await app.close();
  }
});

test('retains the correct count after application restart', async () => {
  const db = createTestDb();
  insertLead(db, { name: 'Before Restart 1', email: 'r1@test.example', createdAtIst: '2026-12-22T08:00:00.000+05:30' });
  insertLead(db, { name: 'Before Restart 2', email: 'r2@test.example', createdAtIst: '2026-12-22T09:30:00.000+05:30' });

  const firstInstance = await startAppOnDb(db, { clock: () => TODAY_NOON_IST });
  try {
    insertLead(db, { name: 'Before Restart 3', email: 'r3@test.example', createdAtIst: '2026-12-22T11:00:00.000+05:30' });
  } finally {
    await firstInstance.close();
  }

  // Simulate process restart against the same database.
  const restartedInstance = await startAppOnDb(db, { clock: () => TODAY_NOON_IST });
  try {
    const res = await restartedInstance.request('/api/stats');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { leadsToday: 3 });
  } finally {
    await restartedInstance.close();
  }
});

test('returns consistent count across multiple instances sharing the same database', async () => {
  const db = createTestDb();
  const instanceA = await startAppOnDb(db, { clock: () => TODAY_NOON_IST });
  const instanceB = await startAppOnDb(db, { clock: () => TODAY_NOON_IST });

  try {
    insertLead(db, { name: 'Shared 1', email: 's1@test.example', createdAtIst: '2026-12-22T09:00:00.000+05:30' });
    insertLead(db, { name: 'Shared 2', email: 's2@test.example', createdAtIst: '2026-12-22T10:00:00.000+05:30' });

    const statsA1 = await instanceA.request('/api/stats');
    const statsB1 = await instanceB.request('/api/stats');
    assert.equal(statsA1.body.leadsToday, 2);
    assert.equal(statsB1.body.leadsToday, 2);

    insertLead(db, { name: 'Shared 3', email: 's3@test.example', createdAtIst: '2026-12-22T11:30:00.000+05:30' });

    const statsA2 = await instanceA.request('/api/stats');
    const statsB2 = await instanceB.request('/api/stats');
    assert.equal(statsA2.body.leadsToday, 3);
    assert.equal(statsB2.body.leadsToday, 3);
  } finally {
    await instanceA.close();
    await instanceB.close();
  }
});

test('excludes yesterday and tomorrow leads from today count', async () => {
  const db = createTestDb();
  // Yesterday (21 Dec 2026 IST) - excluded
  insertLead(db, { name: 'Yesterday', email: 'y1@test.example', createdAtIst: '2026-12-21T23:59:59.999+05:30' });
  // Today (22 Dec 2026 IST) - included
  insertLead(db, { name: 'Today Start', email: 't1@test.example', createdAtIst: '2026-12-22T00:00:00.000+05:30' });
  insertLead(db, { name: 'Today Midday', email: 't2@test.example', createdAtIst: '2026-12-22T10:30:00.000+05:30' });
  insertLead(db, { name: 'Today End', email: 't3@test.example', createdAtIst: '2026-12-22T23:59:59.999+05:30' });
  // Tomorrow (23 Dec 2026 IST) - excluded
  insertLead(db, { name: 'Tomorrow', email: 'tm1@test.example', createdAtIst: '2026-12-23T00:00:00.000+05:30' });

  const app = await startAppOnDb(db, { clock: () => TODAY_NOON_IST });
  try {
    const res = await app.request('/api/stats');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { leadsToday: 3 });
  } finally {
    await app.close();
  }
});

test('respects IST day boundaries including midnight under UTC server timezone', async () => {
  await withTimezone('UTC', async () => {
    // 22 Dec 2026 00:30 IST is 21 Dec 2026 19:00 UTC (still the previous calendar day in UTC).
    const justAfterMidnightIst = new Date('2026-12-22T00:30:00.000+05:30');
    assert.equal(justAfterMidnightIst.getTimezoneOffset(), 0, 'test must execute in UTC');

    const db = createTestDb();
    // Yesterday IST (excluded)
    insertLead(db, { name: 'Prev Day Last Ms', email: 'prev@test.example', createdAtIst: '2026-12-21T23:59:59.999+05:30' });
    // Today IST (included)
    insertLead(db, { name: 'IST Midnight Start', email: 'm0@test.example', createdAtIst: '2026-12-22T00:00:00.000+05:30' });
    insertLead(db, { name: 'IST Early 00:15', email: 'm1@test.example', createdAtIst: '2026-12-22T00:15:00.000+05:30' });
    insertLead(db, { name: 'Before UTC Midnight', email: 'm2@test.example', createdAtIst: '2026-12-22T05:29:59.999+05:30' });
    insertLead(db, { name: 'At UTC Midnight', email: 'm3@test.example', createdAtIst: '2026-12-22T05:30:00.000+05:30' });
    insertLead(db, { name: 'IST End Of Day', email: 'm4@test.example', createdAtIst: '2026-12-22T23:59:59.999+05:30' });
    // Next day IST (excluded)
    insertLead(db, { name: 'Next Day Midnight', email: 'next@test.example', createdAtIst: '2026-12-23T00:00:00.000+05:30' });

    const app = await startAppOnDb(db, { clock: () => justAfterMidnightIst });
    try {
      const res = await app.request('/api/stats');
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { leadsToday: 5 });
    } finally {
      await app.close();
    }
  });
});

test('rolls over count at IST midnight without needing a new lead submission', async () => {
  await withTimezone('UTC', async () => {
    let now = new Date('2026-12-21T23:59:00.000+05:30');
    assert.equal(now.getTimezoneOffset(), 0, 'test must execute in UTC');

    const db = createTestDb();
    insertLead(db, { name: 'Late Night 21 Dec', email: 'late@test.example', createdAtIst: '2026-12-21T23:30:00.000+05:30' });

    const app = await startAppOnDb(db, { clock: () => now });
    try {
      const beforeMidnight = await app.request('/api/stats');
      assert.equal(beforeMidnight.body.leadsToday, 1);

      now = new Date('2026-12-22T00:00:00.000+05:30');
      const atMidnight = await app.request('/api/stats');
      assert.equal(atMidnight.body.leadsToday, 0);
    } finally {
      await app.close();
    }
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

const MAX_EXPECTED_QUERIES = 3;
const EXECUTION_METHODS = new Set(['get', 'all', 'run', 'iterate']);

function instrumentQueryCount(db) {
  const originalPrepare = db.prepare.bind(db);
  const originalExec = db.exec.bind(db);
  let count = 0;

  db.prepare = (sql) => {
    const stmt = originalPrepare(sql);
    return new Proxy(stmt, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (EXECUTION_METHODS.has(prop) && typeof value === 'function') {
          return (...args) => {
            count += 1;
            return value.apply(target, args);
          };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

  db.exec = (sql) => {
    count += 1;
    return originalExec(sql);
  };

  return {
    reset() {
      count = 0;
    },
    getCount() {
      return count;
    },
  };
}

function seedSyntheticData(db, leadCount) {
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });
  addUser(db, { id: 3, role: 'member', team: 'accounts' });

  const ownerNamesById = new Map([
    [1, 'User 1'],
    [2, 'User 2'],
    [3, 'User 3'],
  ]);
  const ownerCycle = [2, 3, null]; // Includes assigned and unassigned leads.
  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?)',
  );

  const baseTime = Date.parse('2026-12-22T12:00:00.000Z');
  const expectedLeads = [];

  for (let i = 0; i < leadCount; i++) {
    const team = i % 2 === 0 ? 'sales' : 'accounts';
    const ownerId = ownerCycle[i % ownerCycle.length];
    const createdAt = new Date(baseTime - i * 60_000).toISOString();
    const notesCount = i % 4; // 0, 1, 2, or 3 notes per lead.
    const name = `Lead ${i + 1}`;

    const { lastInsertRowid } = insertLead.run(
      name,
      `lead${i + 1}@test.example`,
      `Synthetic enquiry ${i + 1}`,
      team,
      ownerId,
      createdAt,
    );

    for (let n = 0; n < notesCount; n++) {
      insertNote.run(lastInsertRowid, 1, `Note ${n + 1}`, `Note ${n + 1}`, createdAt);
    }

    expectedLeads.push({
      id: Number(lastInsertRowid),
      name,
      owner_id: ownerId,
      owner_name: ownerId ? ownerNamesById.get(ownerId) : null,
      notes_count: notesCount,
      created_at: createdAt,
    });
  }

  // Leads are seeded newest-first, so expected order is strictly descending by created_at.
  return expectedLeads;
}

async function fetchLeadsWithQueryCount(leadCount) {
  const t = await startTestServer();
  try {
    const expectedLeads = seedSyntheticData(t.db, leadCount);
    const tracker = instrumentQueryCount(t.db);

    tracker.reset();
    const res = await t.request('/api/leads', { userId: 1 });
    const queryCount = tracker.getCount();

    return { res, queryCount, expectedLeads };
  } finally {
    await t.close();
  }
}

test('GET /api/leads returns accurate owners, unassigned leads, notes counts, and descending order', async () => {
  const { res, expectedLeads } = await fetchLeadsWithQueryCount(10);

  assert.equal(res.status, 200);
  assert.equal(res.body.length, expectedLeads.length);

  for (let i = 0; i < expectedLeads.length; i++) {
    const actual = res.body[i];
    const expected = expectedLeads[i];

    assert.equal(actual.id, expected.id);
    assert.equal(actual.name, expected.name);
    assert.equal(actual.owner_id, expected.owner_id);
    assert.equal(actual.owner_name, expected.owner_name);
    assert.equal(actual.notes_count, expected.notes_count);
    assert.equal(actual.created_at, expected.created_at);

    if (i > 0) {
      assert.ok(
        res.body[i - 1].created_at > actual.created_at,
        'leads must be ordered by created_at DESC',
      );
    }
  }
});

test('GET /api/leads executes a constant number of SQL queries (<= 3) regardless of lead count', async () => {
  const small = await fetchLeadsWithQueryCount(10);
  const large = await fetchLeadsWithQueryCount(400);

  assert.equal(small.res.status, 200);
  assert.equal(small.res.body.length, 10);
  assert.equal(large.res.status, 200);
  assert.equal(large.res.body.length, 400);

  assert.equal(
    small.queryCount,
    large.queryCount,
    `expected constant query count regardless of lead count, but got ${small.queryCount} queries for 10 leads and ${large.queryCount} queries for 400 leads`,
  );

  assert.ok(
    large.queryCount <= MAX_EXPECTED_QUERIES,
    `expected at most ${MAX_EXPECTED_QUERIES} queries (including auth), but got ${small.queryCount} queries for 10 leads and ${large.queryCount} queries for 400 leads`,
  );
});

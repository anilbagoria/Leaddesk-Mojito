import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

async function setupFixture() {
  const t = await startTestServer();
  const { db } = t;

  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });
  addUser(db, { id: 3, role: 'manager', team: 'accounts' });
  addUser(db, { id: 4, role: 'member', team: 'sales' });
  addUser(db, { id: 5, role: 'member', team: 'sales' });
  addUser(db, { id: 6, role: 'member', team: 'accounts' });

  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?)',
  );

  const addLead = (name, team, ownerId, offsetMinutes) => {
    const createdAt = new Date(Date.parse('2026-12-22T12:00:00.000Z') - offsetMinutes * 60_000).toISOString();
    const { lastInsertRowid } = insertLead.run(
      name,
      `${name.toLowerCase().replaceAll(' ', '-')}@test.example`,
      `Confidential message for ${name}`,
      team,
      ownerId,
      createdAt,
    );
    return Number(lastInsertRowid);
  };

  const leads = {
    salesMember4: addLead('Sales Member 4', 'sales', 4, 1),
    salesMember5: addLead('Sales Member 5', 'sales', 5, 2),
    salesUnassigned: addLead('Sales Unassigned', 'sales', null, 3),
    accountsMember6: addLead('Accounts Member 6', 'accounts', 6, 4),
    accountsUnassigned: addLead('Accounts Unassigned', 'accounts', null, 5),
  };

  insertNote.run(leads.salesMember4, 4, 'Secret note S4', 'Secret note S4', '2026-12-22T12:01:00.000Z');
  insertNote.run(leads.salesMember5, 5, 'Secret note S5', 'Secret note S5', '2026-12-22T12:02:00.000Z');
  insertNote.run(leads.accountsMember6, 6, 'Secret note A6', 'Secret note A6', '2026-12-22T12:03:00.000Z');

  return { t, leads };
}

function sortedIds(ids) {
  return [...ids].sort((a, b) => a - b);
}

function assertDenied(res, label) {
  assert.ok(
    res.status === 403 || res.status === 404,
    `${label}: expected 403 or 404, got ${res.status}`,
  );
  assert.equal(res.body?.message, undefined, `${label}: restricted lead details must not be returned`);
  assert.equal(res.body?.email, undefined, `${label}: restricted lead email must not be returned`);
  assert.equal(res.body?.notes, undefined, `${label}: restricted lead notes must not be returned`);
}

function countNotes(db, leadId) {
  return db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = ?').get(leadId).n;
}

// --- GET /api/leads ---

test('GET /api/leads: admin can list all leads from both teams', async () => {
  const { t, leads } = await setupFixture();
  try {
    const res = await t.request('/api/leads', { userId: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(sortedIds(res.body.map((l) => l.id)), sortedIds(Object.values(leads)));
  } finally {
    await t.close();
  }
});

test('GET /api/leads: sales manager can list only sales leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    const res = await t.request('/api/leads', { userId: 2 });
    assert.equal(res.status, 200);
    assert.deepEqual(
      sortedIds(res.body.map((l) => l.id)),
      sortedIds([leads.salesMember4, leads.salesMember5, leads.salesUnassigned]),
    );
  } finally {
    await t.close();
  }
});

test('GET /api/leads: accounts manager can list only accounts leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    const res = await t.request('/api/leads', { userId: 3 });
    assert.equal(res.status, 200);
    assert.deepEqual(
      sortedIds(res.body.map((l) => l.id)),
      sortedIds([leads.accountsMember6, leads.accountsUnassigned]),
    );
  } finally {
    await t.close();
  }
});

test('GET /api/leads: sales member can list only own assigned and unassigned sales leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    const res = await t.request('/api/leads', { userId: 4 });
    assert.equal(res.status, 200);
    assert.deepEqual(
      sortedIds(res.body.map((l) => l.id)),
      sortedIds([leads.salesMember4, leads.salesUnassigned]),
    );
  } finally {
    await t.close();
  }
});

test('GET /api/leads: accounts member can list only own assigned and unassigned accounts leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    const res = await t.request('/api/leads', { userId: 6 });
    assert.equal(res.status, 200);
    assert.deepEqual(
      sortedIds(res.body.map((l) => l.id)),
      sortedIds([leads.accountsMember6, leads.accountsUnassigned]),
    );
  } finally {
    await t.close();
  }
});

// --- GET /api/leads/:id ---

test('GET /api/leads/:id: admin can view leads from both teams', async () => {
  const { t, leads } = await setupFixture();
  try {
    for (const [name, id] of Object.entries(leads)) {
      const res = await t.request(`/api/leads/${id}`, { userId: 1 });
      assert.equal(res.status, 200, `admin should view ${name}`);
      assert.equal(res.body.id, id);
    }
  } finally {
    await t.close();
  }
});

test('GET /api/leads/:id: sales manager can view sales leads but not accounts leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    for (const id of [leads.salesMember4, leads.salesMember5, leads.salesUnassigned]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 2 });
      assert.equal(res.status, 200);
    }
    for (const [name, id] of [
      ['accountsMember6', leads.accountsMember6],
      ['accountsUnassigned', leads.accountsUnassigned],
    ]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 2 });
      assertDenied(res, `sales manager viewing ${name}`);
    }
  } finally {
    await t.close();
  }
});

test('GET /api/leads/:id: accounts manager can view accounts leads but not sales leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    for (const id of [leads.accountsMember6, leads.accountsUnassigned]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 3 });
      assert.equal(res.status, 200);
    }
    for (const [name, id] of [
      ['salesMember4', leads.salesMember4],
      ['salesMember5', leads.salesMember5],
      ['salesUnassigned', leads.salesUnassigned],
    ]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 3 });
      assertDenied(res, `accounts manager viewing ${name}`);
    }
  } finally {
    await t.close();
  }
});

test('GET /api/leads/:id: members can view only own assigned and unassigned leads in their team', async () => {
  const { t, leads } = await setupFixture();
  try {
    // Allowed for sales member 4
    for (const id of [leads.salesMember4, leads.salesUnassigned]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 4 });
      assert.equal(res.status, 200);
    }
    // Denied for sales member 4
    for (const [name, id] of [
      ['salesMember5', leads.salesMember5],
      ['accountsMember6', leads.accountsMember6],
      ['accountsUnassigned', leads.accountsUnassigned],
    ]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 4 });
      assertDenied(res, `sales member 4 viewing ${name}`);
    }

    // Allowed for accounts member 6
    for (const id of [leads.accountsMember6, leads.accountsUnassigned]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 6 });
      assert.equal(res.status, 200);
    }
    // Denied for accounts member 6
    for (const [name, id] of [
      ['salesMember4', leads.salesMember4],
      ['salesMember5', leads.salesMember5],
      ['salesUnassigned', leads.salesUnassigned],
    ]) {
      const res = await t.request(`/api/leads/${id}`, { userId: 6 });
      assertDenied(res, `accounts member 6 viewing ${name}`);
    }
  } finally {
    await t.close();
  }
});

// --- POST /api/leads/:id/notes ---

test('POST /api/leads/:id/notes: admin can add notes to leads from both teams', async () => {
  const { t, leads } = await setupFixture();
  try {
    for (const [name, id] of Object.entries(leads)) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 1,
        body: { text: `Admin note on ${name}` },
      });
      assert.equal(res.status, 201, `admin should add note to ${name}`);
      assert.equal(countNotes(t.db, id), before + 1);
    }
  } finally {
    await t.close();
  }
});

test('POST /api/leads/:id/notes: sales manager can add notes only to sales leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    for (const id of [leads.salesMember4, leads.salesMember5, leads.salesUnassigned]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 2,
        body: { text: 'Manager follow-up' },
      });
      assert.equal(res.status, 201);
      assert.equal(countNotes(t.db, id), before + 1);
    }

    for (const [name, id] of [
      ['accountsMember6', leads.accountsMember6],
      ['accountsUnassigned', leads.accountsUnassigned],
    ]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 2,
        body: { text: 'Unauthorized note' },
      });
      assertDenied(res, `sales manager commenting on ${name}`);
      assert.equal(countNotes(t.db, id), before, `note must not be created on ${name}`);
    }
  } finally {
    await t.close();
  }
});

test('POST /api/leads/:id/notes: accounts manager can add notes only to accounts leads', async () => {
  const { t, leads } = await setupFixture();
  try {
    for (const id of [leads.accountsMember6, leads.accountsUnassigned]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 3,
        body: { text: 'Manager follow-up' },
      });
      assert.equal(res.status, 201);
      assert.equal(countNotes(t.db, id), before + 1);
    }

    for (const [name, id] of [
      ['salesMember4', leads.salesMember4],
      ['salesMember5', leads.salesMember5],
      ['salesUnassigned', leads.salesUnassigned],
    ]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 3,
        body: { text: 'Unauthorized note' },
      });
      assertDenied(res, `accounts manager commenting on ${name}`);
      assert.equal(countNotes(t.db, id), before, `note must not be created on ${name}`);
    }
  } finally {
    await t.close();
  }
});

test('POST /api/leads/:id/notes: members can add notes only to own assigned and unassigned leads in their team', async () => {
  const { t, leads } = await setupFixture();
  try {
    // Allowed for sales member 4
    for (const id of [leads.salesMember4, leads.salesUnassigned]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 4,
        body: { text: 'Member follow-up' },
      });
      assert.equal(res.status, 201);
      assert.equal(countNotes(t.db, id), before + 1);
    }
    // Denied for sales member 4
    for (const [name, id] of [
      ['salesMember5', leads.salesMember5],
      ['accountsMember6', leads.accountsMember6],
      ['accountsUnassigned', leads.accountsUnassigned],
    ]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 4,
        body: { text: 'Unauthorized note' },
      });
      assertDenied(res, `sales member 4 commenting on ${name}`);
      assert.equal(countNotes(t.db, id), before, `note must not be created on ${name}`);
    }

    // Allowed for accounts member 6
    for (const id of [leads.accountsMember6, leads.accountsUnassigned]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 6,
        body: { text: 'Member follow-up' },
      });
      assert.equal(res.status, 201);
      assert.equal(countNotes(t.db, id), before + 1);
    }
    // Denied for accounts member 6
    for (const [name, id] of [
      ['salesMember4', leads.salesMember4],
      ['salesMember5', leads.salesMember5],
      ['salesUnassigned', leads.salesUnassigned],
    ]) {
      const before = countNotes(t.db, id);
      const res = await t.request(`/api/leads/${id}/notes`, {
        method: 'POST',
        userId: 6,
        body: { text: 'Unauthorized note' },
      });
      assertDenied(res, `accounts member 6 commenting on ${name}`);
      assert.equal(countNotes(t.db, id), before, `note must not be created on ${name}`);
    }
  } finally {
    await t.close();
  }
});

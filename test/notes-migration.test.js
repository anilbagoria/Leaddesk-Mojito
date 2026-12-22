import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser } from './helpers.js';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT_DIR, 'server', 'migrations');
const LEGACY_MIGRATIONS = ['001_init.sql', '002_notes.sql', '003_notes_content.sql'];

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'leaddesk-notes-migration-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'leaddesk-notes-migration-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function startAppOnDb(db) {
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 0 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = 'GET', body, userId } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(userId ? { 'x-user-id': String(userId) } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  return { request, close: () => new Promise((r) => server.close(r)) };
}

function seedLegacyProdDb(legacyDir) {
  for (const file of LEGACY_MIGRATIONS) {
    copyFileSync(join(MIGRATIONS_DIR, file), join(legacyDir, file));
  }

  const db = openDb(':memory:');
  migrate(db, legacyDir);

  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });

  const leadId = Number(
    db
      .prepare('INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('Diya Pillai', 'diya@test.example', 'Need help with proposal', 'sales', 2, '2026-12-20T09:00:00.000Z')
      .lastInsertRowid,
  );

  // Legacy note created before/during broken migration 003: body populated, content NULL.
  db.prepare('INSERT INTO notes (id, lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    10,
    leadId,
    2,
    'Follow-up 1: called, waiting on a reply.',
    null,
    '2026-12-20T10:00:00.000Z',
  );

  // Note that already has valid content: must never be overwritten by body.
  db.prepare('INSERT INTO notes (id, lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    11,
    leadId,
    1,
    'Original body text',
    'Existing valid content',
    '2026-12-20T11:00:00.000Z',
  );

  return { db, leadId };
}

test('pending migrations backfill legacy notes where content is NULL without overwriting valid content', () => {
  withTempDir((tempDir) => {
    const { db, leadId } = seedLegacyProdDb(tempDir);

    migrate(db);

    const legacyNote = db.prepare('SELECT id, lead_id, author_id, body, content, created_at FROM notes WHERE id = 10').get();
    assert.deepEqual({ ...legacyNote }, {
      id: 10,
      lead_id: leadId,
      author_id: 2,
      body: 'Follow-up 1: called, waiting on a reply.',
      content: 'Follow-up 1: called, waiting on a reply.',
      created_at: '2026-12-20T10:00:00.000Z',
    });

    const validNote = db.prepare('SELECT id, lead_id, author_id, body, content, created_at FROM notes WHERE id = 11').get();
    assert.deepEqual({ ...validNote }, {
      id: 11,
      lead_id: leadId,
      author_id: 1,
      body: 'Original body text',
      content: 'Existing valid content',
      created_at: '2026-12-20T11:00:00.000Z',
    });
  });
});

test('running pending migrations multiple times is safe and idempotent', () => {
  withTempDir((tempDir) => {
    const { db } = seedLegacyProdDb(tempDir);

    migrate(db);
    const beforeNotes = db.prepare('SELECT * FROM notes ORDER BY id').all();
    const beforeMigrations = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all();

    const secondRun = migrate(db);
    assert.deepEqual(secondRun, []);
    assert.deepEqual(db.prepare('SELECT * FROM notes ORDER BY id').all(), beforeNotes);
    assert.deepEqual(db.prepare('SELECT name FROM schema_migrations ORDER BY name').all(), beforeMigrations);
  });
});

test('GET /api/leads/:id returns recovered legacy note text and preserves existing content', async () => {
  await withTempDirAsync(async (tempDir) => {
    const { db, leadId } = seedLegacyProdDb(tempDir);
    migrate(db);

    const app = await startAppOnDb(db);
    try {
      const res = await app.request(`/api/leads/${leadId}`, { userId: 1 });
      assert.equal(res.status, 200);
      assert.equal(res.body.notes.length, 2);

      assert.deepEqual(res.body.notes[0], {
        id: 10,
        text: 'Follow-up 1: called, waiting on a reply.',
        created_at: '2026-12-20T10:00:00.000Z',
        author: 'User 2',
      });
      assert.deepEqual(res.body.notes[1], {
        id: 11,
        text: 'Existing valid content',
        created_at: '2026-12-20T11:00:00.000Z',
        author: 'User 1',
      });
    } finally {
      await app.close();
    }
  });
});

test('newly created notes via POST /api/leads/:id/notes are returned correctly', async () => {
  await withTempDirAsync(async (tempDir) => {
    const { db, leadId } = seedLegacyProdDb(tempDir);
    migrate(db);

    const app = await startAppOnDb(db);
    try {
      const createRes = await app.request(`/api/leads/${leadId}/notes`, {
        method: 'POST',
        userId: 2,
        body: { text: 'Brand new note after migration' },
      });
      assert.equal(createRes.status, 201);

      const getRes = await app.request(`/api/leads/${leadId}`, { userId: 2 });
      assert.equal(getRes.status, 200);
      const created = getRes.body.notes.find((n) => n.id === createRes.body.id);
      assert.ok(created, 'newly created note should be present');
      assert.equal(created.text, 'Brand new note after migration');
      assert.equal(created.author, 'User 2');
    } finally {
      await app.close();
    }
  });
});

test('freshly seeded database displays non-empty note text via GET /api/leads/:id', async () => {
  await withTempDirAsync(async (tempDir) => {
    const dbPath = join(tempDir, 'seeded-test.db');
    execFileSync(process.execPath, [join(ROOT_DIR, 'server', 'seed.js')], {
      env: { ...process.env, DB_PATH: dbPath },
      stdio: 'pipe',
    });

    const db = openDb(dbPath);
    const app = await startAppOnDb(db);
    try {
      const noteRow = db.prepare('SELECT id, lead_id, body, content FROM notes ORDER BY id LIMIT 1').get();
      assert.ok(noteRow, 'seed script should create notes');

      const res = await app.request(`/api/leads/${noteRow.lead_id}`, { userId: 1 });
      assert.equal(res.status, 200);
      assert.ok(res.body.notes.length > 0, 'lead should include its seeded notes');

      for (const note of res.body.notes) {
        assert.equal(typeof note.text, 'string', `seeded note ${note.id} text should be a string, got ${note.text}`);
        assert.ok(note.text.length > 0, `seeded note ${note.id} text should not be empty`);
      }

      const matched = res.body.notes.find((n) => n.id === noteRow.id);
      assert.equal(matched.text, noteRow.body);
    } finally {
      await app.close();
      db.close();
    }
  });
});

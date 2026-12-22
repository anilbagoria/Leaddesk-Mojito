import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser } from './helpers.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'migrations');
const PRE_005_MIGRATIONS = [
  '001_init.sql',
  '002_notes.sql',
  '003_notes_content.sql',
  '004_backfill_notes_content.sql',
];

test('migration 005 deduplicates legacy submission_id values without deleting leads, notes, or emails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leaddesk-mig005-'));
  try {
    for (const file of PRE_005_MIGRATIONS) {
      copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    }

    const db = openDb(':memory:');
    migrate(db, dir);
    addUser(db, { id: 1, role: 'admin', team: 'sales' });

    const insertLead = db.prepare(
      'INSERT INTO leads (id, name, email, message, team, submission_id) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertLead.run(1, 'Original', 'dup@test.example', 'Hello', 'sales', 'dup-key');
    insertLead.run(2, 'Duplicate 1', 'dup@test.example', 'Hello', 'sales', 'dup-key');
    insertLead.run(3, 'Duplicate 2', 'dup@test.example', 'Hello', 'sales', 'dup-key');
    insertLead.run(4, 'Null A', 'n1@test.example', 'Hello', 'sales', null);
    insertLead.run(5, 'Null B', 'n2@test.example', 'Hello', 'sales', null);

    db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)').run(2, 1, 'Keep me', 'Keep me');
    db.prepare('INSERT INTO outbox (to_addr, subject, body) VALUES (?, ?, ?)').run(
      'dup@test.example',
      'Thanks for your enquiry',
      'Historical email',
    );

    migrate(db);

    // No historical data deleted.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 5);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);

    // Earliest row keeps submission_id; later duplicates are cleared to NULL.
    const rows = db.prepare('SELECT id, submission_id FROM leads ORDER BY id').all().map((r) => ({ ...r }));
    assert.deepEqual(rows, [
      { id: 1, submission_id: 'dup-key' },
      { id: 2, submission_id: null },
      { id: 3, submission_id: null },
      { id: 4, submission_id: null },
      { id: 5, submission_id: null },
    ]);

    // Running migrations again is safe and idempotent.
    assert.deepEqual(migrate(db), []);

    // Unique index rejects future duplicate non-null submission IDs while allowing NULL.
    assert.throws(
      () => insertLead.run(6, 'Should Fail', 'x@test.example', 'Hi', 'sales', 'dup-key'),
      /UNIQUE constraint failed/,
    );
    insertLead.run(7, 'Null C', 'n3@test.example', 'Hi', 'sales', null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('multiple concurrent requests across two app instances sharing one DB create only one lead and email', async () => {
  const db = openDb(':memory:');
  migrate(db);

  const startInstance = async () => {
    const app = createApp({ db, mailer: createMailer(db, { delayMs: 10 }) });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
      submit: (body) =>
        fetch(`${base}/api/leads`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(async (res) => ({ status: res.status, body: await res.json() })),
      close: () => new Promise((r) => server.close(r)),
    };
  };

  const a = await startInstance();
  const b = await startInstance();
  try {
    const payload = { name: 'Sam', email: 'sam@test.example', message: 'Hi', submission_id: 'shared-uuid' };
    const responses = await Promise.all([a.submit(payload), b.submit(payload), a.submit(payload)]);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);

    const leadId = responses[0].body.id;
    assert.ok(Number.isInteger(leadId));
    for (const r of responses) {
      assert.ok([200, 201].includes(r.status));
      assert.equal(r.body.id, leadId);
    }
    assert.equal(responses.filter((r) => r.status === 201).length, 1);
    assert.equal(responses.filter((r) => r.status === 200).length, 2);
  } finally {
    await a.close();
    await b.close();
  }
});

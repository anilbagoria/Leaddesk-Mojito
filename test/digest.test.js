import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { digestWindow } from '../server/lib/digest.js';

// Fixed digest run time: 22 Dec 2026 at 09:00:00 IST (03:30:00 UTC).
// The previous day in IST is 21 Dec 2026:
//   start: 2026-12-21T00:00:00.000+05:30 (2026-12-20T18:30:00.000Z)
//   end:   2026-12-21T23:59:59.999+05:30 (2026-12-21T18:29:59.999Z)
const DIGEST_RUN_TIME = new Date('2026-12-22T09:00:00.000+05:30');
const EXPECTED_DATE = '2026-12-21';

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

function insertLead(db, { name, email, team = 'sales', createdAtIst }) {
  const createdAtUtc = new Date(createdAtIst).toISOString();
  db.prepare(
    'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(name, email, `Synthetic enquiry from ${name}`, team, createdAtUtc);
}

test('digestWindow covers 00:00:00.000 to 23:59:59.999 IST of the previous day under UTC', async () => {
  await withTimezone('UTC', () => {
    assert.equal(DIGEST_RUN_TIME.getTimezoneOffset(), 0, 'test must execute in UTC');

    const { ymd, start, end } = digestWindow(DIGEST_RUN_TIME);

    assert.equal(ymd, EXPECTED_DATE);
    assert.equal(start.toISOString(), '2026-12-20T18:30:00.000Z');
    assert.equal(end.toISOString(), '2026-12-21T18:29:59.999Z');
  });
});

test('daily digest includes all IST leads from 21 Dec 2026 (including early morning) under UTC', async () => {
  await withTimezone('UTC', async () => {
    assert.equal(DIGEST_RUN_TIME.getTimezoneOffset(), 0, 'test must execute in UTC');

    const t = await startTestServer({ clock: () => DIGEST_RUN_TIME });
    try {
      const syntheticLeads = [
        // Before midnight IST (20 Dec 2026) - must be excluded
        {
          name: 'Prev Day Last Ms',
          email: 'prev-last-ms@test.example',
          createdAtIst: '2026-12-20T23:59:59.999+05:30',
          included: false,
        },
        // Start of day & right after midnight IST (21 Dec 2026) - must be included
        {
          name: 'Exact Midnight Start',
          email: 'midnight-start@test.example',
          createdAtIst: '2026-12-21T00:00:00.000+05:30',
          included: true,
        },
        {
          name: 'After Midnight 1ms',
          email: 'after-midnight@test.example',
          createdAtIst: '2026-12-21T00:00:00.001+05:30',
          included: true,
        },
        // Early morning IST (before 05:30 IST / 00:00 UTC) - must be included
        {
          name: 'Early Morning 00:57 IST',
          email: 'early-0057@test.example',
          createdAtIst: '2026-12-21T00:57:00.000+05:30',
          included: true,
        },
        {
          name: 'Before UTC Midnight 05:29:59.999 IST',
          email: 'before-utc-midnight@test.example',
          createdAtIst: '2026-12-21T05:29:59.999+05:30',
          included: true,
        },
        {
          name: 'At UTC Midnight 05:30 IST',
          email: 'at-utc-midnight@test.example',
          createdAtIst: '2026-12-21T05:30:00.000+05:30',
          included: true,
        },
        // Midday & late evening IST (21 Dec 2026) - must be included
        {
          name: 'Midday 12:00 IST',
          email: 'midday@test.example',
          createdAtIst: '2026-12-21T12:00:00.000+05:30',
          included: true,
        },
        {
          name: 'Late Evening 23:30 IST',
          email: 'late-evening@test.example',
          createdAtIst: '2026-12-21T23:30:00.000+05:30',
          included: true,
        },
        {
          name: 'End Of Day 23:59:59.999 IST',
          email: 'end-of-day@test.example',
          createdAtIst: '2026-12-21T23:59:59.999+05:30',
          included: true,
        },
        // Next day IST (22 Dec 2026) - must be excluded
        {
          name: 'Next Day Midnight',
          email: 'next-midnight@test.example',
          createdAtIst: '2026-12-22T00:00:00.000+05:30',
          included: false,
        },
        {
          name: 'Next Day Morning',
          email: 'next-morning@test.example',
          createdAtIst: '2026-12-22T08:59:00.000+05:30',
          included: false,
        },
      ];

      for (const lead of syntheticLeads) {
        insertLead(t.db, lead);
      }

      const expectedNames = syntheticLeads.filter((l) => l.included).map((l) => l.name);
      const excludedNames = syntheticLeads.filter((l) => !l.included).map((l) => l.name);

      const res = await t.request('/api/internal/digest', { method: 'POST' });

      assert.equal(res.status, 200);
      assert.equal(res.body.date, EXPECTED_DATE);
      assert.deepEqual(
        res.body.leads.map((l) => l.name),
        expectedNames,
      );
      assert.equal(res.body.count, expectedNames.length);

      const email = t.db.prepare('SELECT subject, body FROM outbox ORDER BY id DESC LIMIT 1').get();
      assert.ok(email, 'digest email should be written to outbox');
      assert.equal(email.subject, `Lead summary for ${EXPECTED_DATE}`);
      for (const name of expectedNames) {
        assert.match(email.body, new RegExp(name));
      }
      for (const name of excludedNames) {
        assert.doesNotMatch(email.body, new RegExp(name));
      }
    } finally {
      await t.close();
    }
  });
});

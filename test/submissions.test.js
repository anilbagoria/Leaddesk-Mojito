import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

async function setup(t) {
  const server = await startTestServer();
  t.after(() => server.close());
  const submit = (submission_id) => server.request('/api/leads', {
    method: 'POST',
    body: { name: 'Sam', email: 'sam@test.example', message: 'Pricing?', submission_id },
  });
  const counts = () => {
    const { leads, emails } = server.db.prepare(`
      SELECT (SELECT COUNT(*) FROM leads) AS leads,
             (SELECT COUNT(*) FROM outbox WHERE subject = 'Thanks for your enquiry') AS emails
    `).get();
    return { leads, emails };
  };
  return { submit, counts };
}

for (const concurrent of [true, false]) {
  const scenario = concurrent ? 'double tap' : 'retry after success';
  test(`${scenario} creates one lead and one thank-you email`, async (t) => {
    const { submit, counts } = await setup(t);
    const send = () => submit('same-submission');
    const responses = concurrent ? await Promise.all([send(), send()]) : [await send(), await send()];
    assert.deepEqual(counts(), { leads: 1, emails: 1 });
    for (const response of responses) {
      assert.ok([200, 201].includes(response.status));
      assert.ok(Number.isInteger(response.body.id));
    }
    assert.equal(responses[0].body.id, responses[1].body.id);
  });
}

test('distinct submissions from the same email remain separate', async (t) => {
  const { submit, counts } = await setup(t);
  const first = await submit('first');
  const second = await submit('second');
  assert.notEqual(first.body.id, second.body.id);
  assert.deepEqual(counts(), { leads: 2, emails: 2 });
});

test('requests without submission_id preserve existing behaviour', async (t) => {
  const { submit, counts } = await setup(t);
  const first = await submit(undefined);
  const second = await submit(null);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);
  assert.deepEqual(counts(), { leads: 2, emails: 2 });
});

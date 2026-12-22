# Lead Desk incidents

## 1. The daily summary missed an enquiry just after midnight

### How I found the missing lead

I selected Asha Rao (admin) so I could see leads from both teams. I counted
15 leads received on 21 December 2026, but the dashboard summary showed
only 14. I compared the lead list with the summary email saved in the
`outbox` table. Kavya Nair's enquiry was missing from the email even
though it appeared on the Leads page at 12:57 AM Indian Standard Time (IST).

### Why it happened

The summary should include every lead received on the previous day in
India. The code used the server's local time for the start of the day
and Indian time for the end.

On my machine (UTC+03:00), midnight was already 2:30 AM in India.
That meant the summary skipped the first two and a half hours of the day.

| Time in India | What happened on 21 December |
| --- | --- |
| 12:00 AM | The summary should have started here. |
| 12:57 AM | Kavya Nair submitted an enquiry. |
| 2:30 AM | The old code started counting leads here. |

### What I changed

In `server/lib/digest.js`, I updated `digestWindow` to use India's time
offset (`+05:30`) for midnight, just as it already did for the end of
the day. The summary now starts at midnight in India regardless of
the server's time zone.

### How I checked the fix

- **Dashboard check.** I ran the summary again for 21 December.
  It showed all 15 leads, including Kavya Nair's enquiry in the digest.
- **Automated tests.** I ran the two tests in `test/digest.test.js` with
  the server set to UTC. In this separate test setup, the old code
  started counting at 5:30 AM IST and included only 4 of 8 expected leads.
  After the fix, both tests passed without changes. They check that the
  summary and email include all 8 leads, from midnight through the last
  millisecond of the day, and exclude leads from the days on either side.

## 2. Leads today dropped to zero after a restart

### How I reproduced it

I submitted enquiries, checked the dashboard count, and restarted the
backend. The counter dropped to zero even though the leads were still
in the database.

### Why it happened

Each running copy of the API kept its own count in memory. A new copy
started at zero and counted only enquiries it received. On AWS Lambda,
two dashboard requests can reach different copies, so the count could
drop even when nobody restarted the server.

The old code also checked for a new day only when an enquiry arrived.
Until then, the dashboard could still show yesterday's count.

### What I changed

In `server/app.js`, I removed the in-memory counter. Each time the
dashboard requests `GET /api/stats`, the API counts leads in the shared
database from midnight today in India up to, but excluding, midnight
tomorrow. A lead received exactly at midnight belongs to the new day.

### How I checked the fix

- **Dashboard check.** After submitting a new enquiry, I saw the count
  increase by one. It stayed the same after I restarted the backend
  and refreshed the dashboard.
- **Automated tests.** All six tests in `test/stats.test.js` failed before
  the fix and passed afterwards. They cover existing leads, restarts,
  multiple API instances, leads outside today, and the change of day
  at midnight IST even when no new enquiry arrives.

## 3. The Leads page slowed down as the list grew

### How I found the problem

Chrome showed one request to `GET /api/leads` taking 47 ms locally.
I counted the SQL queries behind that request. Loading 403 leads as
an admin took 672 queries, including 403 note counts and 267 owner
lookups. At about 10 ms per database round trip in production, those
queries could add up to roughly 6.7 seconds of waiting.

### Why it happened

After loading the list, the API asked the database for each lead's
note count and, if assigned, its owner's name. Each extra lead added
one or two more trips to the database.

### What I changed

I replaced the loop in `server/app.js` with one query that joins leads
to users and notes. A left join keeps leads with no owner or notes.
Grouping by lead ID gives one row per lead, and counting note IDs
returns zero when there are no notes.

### How I checked the fix

The regression test measured 19 queries for 10 leads and 669 for 400
before the fix. Both sizes passed the same query limit after the fix.
The tests also checked owner names, note counts and newest-first ordering.

On the local database, the admin request now used just 2 queries, one
to identify the user and one to fetch the list. It returned 403 unique
leads and the note counts added up to all 399 notes in the database.

## 4. Managers could see leads from other teams

### How I found the problem

I selected Ravi Menon, the Sales manager, and saw Accounts leads in
the list. Switching to Meera Shah, the Accounts manager, showed Sales
leads too. The API tests also showed that managers and members could
open restricted leads and add notes to them.

### Why it happened

The list used the same rule for managers and admins, giving both access
to every team. The routes for opening a lead and adding a note checked
only that the user was signed in and the lead existed. They skipped the
check for whether that user could access that lead.

### What I changed

I updated `leadScope` in `server/lib/access.js` and used it for all three
actions in `server/app.js`. Admins can access all leads. Managers can
access their own team's leads. Members can access leads in their team
that are unassigned or assigned to them.

If a lead is outside the user's scope, the API returns the same 404
response as for a missing lead. It does not return details or save a note.

### How I checked the fix

- **Manual check.** I switched between all five users. The admin saw
  403 leads. The Sales manager saw only the 266 Sales leads, and the
  Accounts manager saw only the 137 Accounts leads. Both members saw
  only their own or unassigned leads within their team.
- **Automated tests.** Before the fix, 8 of the 13 tests in
  `test/access.test.js` failed. All 13 now pass, covering the list,
  lead details and adding notes for each role.

## 5. Notes showed the author and date but no text

### How I found the problem

On Diya Pillai's lead, I could see the note author and timestamp, but
the text was blank. The original text was still in the database in
`body`. The API reads `content`, which was NULL for all 399 local notes.

### Why it happened

Migration 003 added `content` but copied text only where that new column
already had a value. It skipped the old notes. The seed script also
wrote only to `body`, so a fresh installation had the same problem.

### What I changed

The migration runner skips files it has already applied. I left 003
unchanged and added 004 to copy `body` into `content` only when the
content is missing and the original text exists. The seed script now
fills both columns when creating sample notes.

### How I checked the fix

Three of the five regression tests failed before the fix. All five
now pass, including checks for existing content, repeated migrations,
API responses and fresh sample data.

After running `npm run migrate`, I compared all 399 notes with the
backup. Every missing text matched its original body. No other fields
changed, including note IDs, authors, timestamps and lead IDs.

## 6. One enquiry could create two leads and two thank-you emails

### How I reproduced it

I sent two requests with the same submission ID to an isolated test
server. Both a double tap and a retry after success produced two leads
and two thank-you messages in the outbox.

### Why it happened

The form already sent a submission ID, but the API sent an email before
saving the lead and never checked whether it had processed that ID.
The database allowed repeated IDs, so both requests could succeed.

### What I changed

Migration 005 makes each non-null submission ID unique. For historical
duplicates, it keeps the ID on the earliest lead and clears that field
on later copies. It preserves the leads, notes and emails.

The API now saves the lead first. Only the request that creates the
lead sends the email. A retry returns the original lead ID. The form
also disables Send while waiting for a response.

### How I checked the fix

The automated tests now find one lead and one outbox message for each
repeated submission, including concurrent requests to two app instances.
Different IDs from the same email address still create separate leads.
Requests without IDs keep their previous behaviour.

### Remaining limitation

If email delivery fails after the lead is saved, retrying the form
does not resend the email. Email delivery needs a separate retry process.

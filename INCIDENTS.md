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

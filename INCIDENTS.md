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

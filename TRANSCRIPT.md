# Lead Desk AI conversations

## Conversation records

- [Codex chat in Hinglish and English](transcripts/codex.txt) contains
  the original user and assistant message text from the first 66 completed
  turns, through the initial transcript draft. Speaker labels and turn
  numbers were added for navigation. The export references attachments
  by filename and does not embed images, pasted files or tool logs.
- [Antigravity CLI chat](transcripts/antigravity.txt) contains the original
  text of 16 user prompts and 25 assistant replies and progress updates
  from the VS Code terminal session. It covers setup, testing and fixes
  for all six issues, and the request for a chat export. Speaker labels
  separate messages. System metadata and tool logs are excluded.

## English overview

The table pairs each regression test with its fix. The [incident report](INCIDENTS.md)
explains how each issue was reproduced and verified.

I reproduced issues in the browser, compared results with the expected
behaviour, and ran Git commands to record the tests and fixes separately.
I used Codex and Antigravity CLI in the VS Code terminal to investigate the code,
write regression tests, implement fixes, check results, and draft the
[incident report](INCIDENTS.md).

| Issue | What we checked | Test / fix commits |
| --- | --- | --- |
| Daily summary | I found 15 leads on the list but only 14 in the summary. We tested the date boundaries in Indian time. | b2f6e75 / fb040bc |
| Daily counter | I restarted the backend and saw the count reset. We tested restarts and multiple app instances sharing a database. | b59c6b5 / 211dbbc |
| Slow lead list | I checked the browser request time. Codex measured the SQL queries behind it, which fell from 672 to 2 for 403 leads. | 2501756 / 87ad907 |
| Team permissions | I switched between users to check visibility. Automated tests also covered reading individual leads and adding notes. | 0c2bffa / 07c3887 |
| Missing notes | I found a blank note and ran the repair migration. Codex compared 399 restored notes with the backup. | 1280c0b / 2008c03 |
| Duplicate submissions | Automated tests checked double taps, retries, and separate enquiries from the same email address. | de19a2e / e2ee522 |

Codex also updated the test command in commit 87218b1 so that
`npm test` discovered all 38 tests on Windows.

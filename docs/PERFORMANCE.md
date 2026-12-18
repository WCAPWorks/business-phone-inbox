# Performance notes

Measured 2026-12-13 on isolated synthetic data (2,000
conversations; 100,000 messages in 100 threads), warm local
production builds. Absolute numbers are laboratory values, not
field guarantees.

- Inbox first page (50 conversations, cursor): ~3.5 ms p50
  database-side; thread incremental sync: ~0.2 ms; thread page
  over a 1,000-message conversation: ~2.2 ms. Hot queries use
  composite indexes (`conversations_inbox_page_idx`,
  `messages_thread_page_idx`); no additional indexes were needed
  at this scale.
- Initial JavaScript: ~129 KB gzip (framework + app shell);
  the voice SDK and other heavy features load lazily on demand.
- Polling is visibility-aware (pauses in hidden tabs), push
  notifications refresh instantly, and thread fetches are
  revision-conditional, so idle tabs cost little.
- The background worker ticks every 30 seconds with one indexed
  due-scan when idle. It runs as its own service so scheduled
  messages and campaigns keep working independently of web
  requests; do not use sleep-to-zero hosting for the app or
  worker (inbound webhooks and calls must answer immediately).
- Per-request authorization provisioning is read-only when there
  is nothing to claim or import (no write transaction per poll).
- Attachments are size-bounded (≤1 MB decoded images) and stored
  in Postgres; plan database storage and backups accordingly as
  media volume grows.

Typical running costs (list prices, Dec 2026): Railway hosting
roughly $12–18/mo for a small team (always-on app + worker +
Postgres, Hobby plan + usage), scaling with CPU/memory use;
Twilio US SMS $0.0083/segment plus carrier fees, MMS $0.022,
numbers $1.15/mo, voice $0.014/min outbound — message and call
volume, not hosting, dominates at scale. There are no per-user
software fees.

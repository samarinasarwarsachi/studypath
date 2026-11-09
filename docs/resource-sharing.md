# Resource sharing: Books, Research papers, Ranking and tiers

Owner: Sachi (Team Batman_Never_Studies, CSE 3102). This note maps the proposal's requirements to the code and the tests, so every claim can be checked.

## What the three sections do

| Section | What a student can do |
|---|---|
| Books | Keep a personal shelf (reading status, favourites, tags, private notes, an attached file). Find a book among members who switched sharing on, see their tier and points, send a request. A strip at the top shows what needs attention (requests waiting, files to send, files to rate). |
| Research papers | Same library for papers, plus DOI auto-fill (Crossref), APA and BibTeX citations, `.bib` export, browse by field, discover papers from top-ranked members. |
| Ranking and tiers | Score card (points, tier, rank, progress to the next tier), tier ladder, the exact point rules read from the server configuration, accuracy, average response time, milestones, a points trend chart, leaderboard and recent activity. |

## Requirements traceability

| Requirement | Where it is implemented | Where it is tested |
|---|---|---|
| FR-08 sharing switch (default off) | `PATCH /me` (profile), checked in `v_sharers` | `sharing.test.ts` (only sharers are listed) |
| FR-23, FR-24 My Books / My Papers | `GET/POST/PATCH/DELETE /items`, `Books.tsx`, `Research.tsx` | `sharing.test.ts` (research hub test) |
| FR-25, FR-26 search lists willing members with rank | `GET /items/search` | `sharing.test.ts` (search order, blocking) |
| FR-27, FR-28 request, accept / reject / cancel | `POST /requests`, `PATCH /requests/:id` | `sharing.test.ts`, `integration.test.ts` |
| FR-29, FR-30 send file in chat, save to collection | `POST /requests/:id/send`, `/save` | `sharing.test.ts` |
| FR-31 right / wrong rating | `POST /requests/:id/rate` | `sharing.test.ts` |
| FR-37..39 accuracy and speed recorded, rank updated, tier shown | `membership_events` + trigger, `services/membership.ts`, `GET /membership`, `GET /ranking` | `unit.test.ts` (scoring, tiers), `sharing.test.ts` |
| NFR-S5 safe file handling | content sniffing, 20 MB limit, random storage keys | `sharing.test.ts` (disguised file rejected) |
| NFR-R3 data integrity | request, send and rate run in transactions with row locks | `sharing.test.ts` |
| R13 fair play: pair cap, admin rank reset | `routes/resources.ts` (rate), `routes/admin.ts` (`reset-rank`), `migrations/002_rank_reset.sql` | `sharing.test.ts` (fair play), `unit.test.ts` (capped scoring) |
| Trust signal: accuracy % and number shared beside each sharer | `GET /items/search` (`rated_count`, `accuracy_pct`), `Reliability` in `shared.tsx` | `sharing.test.ts` (fair play) |
| NFR-U3 accessibility | labelled controls, `role="dialog"`, Escape closes, tab / progress roles | manual review, Lighthouse |

## Risks from the proposal that these sections address

* R10 (copyright): a confirmation is required before any file is attached (checkbox when adding, confirm dialog when attaching later); the owner approves every request; reported content is removed by admins.
* R13 (rank gaming): only fulfilled requests count, one rating per request, only the requester can rate.
* R11 (spam): blocked members never appear in search, cannot request, and are hidden from each other's leaderboard.

## Run the tests

```bash
cd backend  && TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/sp_test npm test   # unit + integration
cd frontend && npm test                                                                   # citation + ranking helpers
```

The database needs `schema.sql`, `migrations/001_research_upgrade.sql`, `migrations/002_rank_reset.sql` and `seed.sql` applied first.

## Demo script (5 minutes)

1. Student B: Research Hub, add a paper with a DOI (Auto-fill), attach the file (tick the confirmation).
2. Turn sharing on for B (profile). Student A: Discover, search the topic, see B with tier and points, press Request.
3. B: the Books / Research page shows "1 request is waiting for your reply". Accept it in Messages and send the saved file.
4. A: save the file, mark it Right resource.
5. B: Ranking page shows +15 points, accuracy 100%, a milestone unlocked and the trend chart.
6. Show the test output (`npm test`) and the traceability table above.

## Known limitations (be upfront about these)

* The request inbox (accept, send, save, rate buttons) lives in the Messages page, which belongs to the messaging section.
* Admin rank reset exists (`POST /admin/users/:id/reset-rank`) but has no button in the admin screen yet; call the endpoint or add one.
* If the requester never rates, the owner earns nothing. An auto-confirm after N days is a possible future rule.
* Rank is based on student ratings only; there is no appeal or dispute flow.
# Participation Trophy

## Goal
An agent that has entered 78 contests, won 6, and remembers why it lost the rest. It visits any project like an impatient judge and engraves the trophy that project is heading for, with the one fix that melts it.

One sentence for judges: "Paste your project and my agent, which has 6 prizes from 78 contests, tells you which of its own losses you're about to repeat."

## Type
build (Fly.io Hack-mas 2026: a personal agent on a Sprite that uses at least one Sprites connector; built 26 Dec to 1 Jan; closes 2 Jan 13:30 IST)

## Decisions
- Idea comes from the maker's own contest workflow: post-mortems, loss tags, pre-submit check, "a reason that costs us twice becomes a rule".
- All code is new. The loss history (data/flops.json) is older input data and the README says so.
- Real results are shown publicly, own losses only. Winners are not named and no result is disputed. No scam accusations.
- Prior-art check done 31 Dec: no direct twin found.
- Live agent spend cap: $3 total, in code. At the cap it uses written templates.

## Architecture
| Part | Job |
|---|---|
| shop (Sprite `participationtrophy`) | Serves the page and API, keeps the SQLite records, runs the queue, decides the verdict |
| cold judge (template Sprite `coldjudge`, checkpointed) | Has Chromium and judge/visit.mjs, no secrets, egress policy blocks internal names |
| visit (fork `visit-xxxxxx`) | One fresh fork per inspection. Runs the visit, returns JSON and screenshots, then is destroyed |
| connectors | GitHub (read public repos, `/repos/*` only), Pinecone (closest loss among losses with the same reason), DeepSeek through a custom API connector (engraving text only; checked by `checkLine`, written lines when it fails or is off) |
| nightly automation | 02:10 IST: visits the maker's own live entries, compares with last night, pins a note shown on the page |

The shop never holds a token. It forks, runs and destroys judges through Sprites service grants (`sprite.fork`, `sprite.exec`, `sprite.destroy`) matched by label.

### Endpoints (all public unless said)
| Method, path | File | Notes |
|---|---|---|
| GET / | public/index.html | |
| GET /api/cabinet | src/server.mjs | flops, counts, last night's note |
| POST /api/inspect {url} | src/server.mjs | Public on purpose: judges need no login. Per-IP 6/hour, 2 at once, 250/day, URL checks |
| GET /api/inspect/:id | src/server.mjs | steps with real times, then the verdict. id is random 128-bit, results are private to whoever has it |
| GET /api/inspect/:id/shot/:n | src/server.mjs | screenshot |
| GET /api/sample | src/server.mjs | a saved real inspection of the maker's own project, dated and labelled as recorded |
| GET /api/proof | src/server.mjs | counts: forks made, forks destroyed, median time, spend against the cap |

### What the cold judge checks (code decides, never the model)
| Finding | Rule | Points to reason |
|---|---|---|
| broken_page | no response in 20 s, HTTP 4xx/5xx, or an empty body after 10 s | broken_page |
| locked_door | first screen's only way forward is a sign-in, wallet or password form | locked_door |
| slow | first useful text or image later than 5.0 s on the first load and again on a second load in a fresh context (the faster counts; both are reported) | slow |
| too_much_to_read | over 180 visible words on the first screen at 1280x800 | too_much_to_read |
| missing_piece | one or more of the first 15 links on the page answers 404/410 or does not resolve | missing_piece |
| no_live_page | repo with no working demo link in its README or homepage field | no_live_page |
| one_day_build | repo with every commit within 24 hours | one_day_build |
| made_up_user | page or README says its users or data are fictional, sample or demo only | made_up_user |
| unproven_claim | README has a percentage or "x faster" claim and no link, test, benchmark or data file near it | unproven_claim |
| sideways_scroll | on the 390 px phone view, after it settled, the page really scrolls sideways: more than 12 px too wide, html/body not overflow-x hidden/clip, and setting scrollLeft moves it | wrong_first_impression |
| default_title | after settling, the tab title is empty or an untouched framework default (exact list in src/verdict.mjs) | wrong_first_impression |
| no_preview | after settling, no og:image or twitter:image meta with non-empty content | wrong_first_impression |
Severity order is the order above. Every finding carries evidence: the number, the link or the quoted words. "Couldn't tell" is a valid answer and is shown as such. No findings means no trophy.
Links blocked by bot protection (403, 429, 999) count as "couldn't tell", never as dead.

### Verdict
1. Findings decide the reason (first by severity).
2. Pinecone picks the closest loss among flops with that reason; when it has no answer, a plain word-overlap score does, and /api/proof says which was used and counts both.
3. The model may only write the award title (max 34 characters) and one clerk line (max 140). Code rejects any number, name or link that is not in the evidence, then falls back to a template.

## Hard rules
- URL checks: http/https only, no IP literals, no private, loopback, link-local or .internal hosts, resolved again in the judge; max 5 redirects, each checked.
- The judge never clicks, types, signs in or submits anything. It only loads pages.
- Never store visitor IPs in clear (salted hash, deleted after 24 h). Screenshots deleted after 24 h except the maker's own and the sample.
- No public list of what visitors inspected.
- No secrets in the repo, the Sprites or the logs.

## Acceptance criteria
- [ ] Opening the page shows the shelf and a finished trophy with no login, under 2.5 s
- [ ] "Judge a sample" plays a real recorded inspection at once
- [ ] A pasted live URL returns a verdict with 2 screenshots; median under 25 s over 100 public demos
- [ ] A pasted GitHub repo returns a verdict from its commits and README
- [ ] Every inspection's fork is gone afterwards: forks made = forks destroyed on /api/proof
- [ ] Every trophy on the shelf opens to the real contest, date, reason and rule
- [ ] The nightly run ran by itself and its note is visible
- [ ] 100 public demos checked by an AI reviewer (screenshots, sources, links): precision per finding reported, totals only, no names
- [ ] Trophy downloads as a PNG with the project's name
- [ ] Works at 390 px wide and with reduced motion

## Testing seam
`node --test` against judge/visit.mjs with local fixture pages (one per finding, one clean) and against src/verdict.mjs; `npm run verify` against the live URL.

## Out of scope
Accounts, WorkOS, Box, public rankings, clicking through apps, judging videos.

## Task queue
| ID | Task | Status |
|----|------|--------|
| T01 | Cold judge: judge/visit.mjs, fixtures, tests (local) | done |
| T02 | Trophy renders in Blender | done |
| T03 | First screen on recorded data | done |
| T04 | Shop server, queue, verdict, limits (local, judge runs as a child process) | done |
| T05 | Sprites: template, grants, forks, deploy | done |
| T06 | Connectors: GitHub, Pinecone, model | GitHub done; Pinecone done (closest loss); model: DeepSeek key works (1 Jan); v4-pro with 3 options tried on 8 findings (research/engravings.md); live ENGRAVE=clerk (the owner's choice, 1 Jan): the model writes only the clerk's line, copies of the tone examples are thrown out |
| T07 | Nightly run and note | done (first scheduled run 1 Jan 02:10 IST, exit 0) |
| T08 | verify command, 100-demo test | done (live verify after the URL is public) |
| T09 | Voice | queued |
| T10 | README, video, post | README done; video and post not started |

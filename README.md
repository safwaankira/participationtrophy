# Participation Trophy

**Paste your project. My agent has entered 78 contests, won 6, and tells you which of its losses you're about to repeat.**

Live: https://participationtrophy-b6vdx.sprites.app (no login, press "Judge a sample")

It is a tacky 1987 trophy shop. The shelf holds one plastic trophy for each kind of contest I really lost, with the date, the reason and the rule I took from it. Paste a link and a throwaway computer opens your project like an impatient judge. You leave with the trophy you're heading for, engraved with your project's name, and the one thing to fix.

At 02:10 India time it goes round my own live projects and pins a note to the counter.

## What happens when you press "Judge it"

1. The shop (Sprite `participationtrophy`) checks the link: public web pages only.
2. It forks a clean judge Sprite from a checkpoint. The fork is brand new and has no keys.
3. The fork opens your page, times the first useful content, reads the first screen, tries the first 15 links and takes two photos. It never clicks, types or signs in.
4. The shop copies the photos out and destroys the fork.
5. Code picks the finding and the closest loss of mine. A language model may only write the engraving, and any number, name or link it invents is thrown out.

## How it uses Sprites

| What | Where |
|---|---|
| Fork, run in and destroy another Sprite with no token, through service grants matched by label | `src/driver.mjs` |
| A checkpoint as the clean judge every visit starts from | `tools/deploy.sh` |
| GitHub connector: reads public repos. The shop never holds the token, and private repos look exactly like missing ones | `src/connectors.mjs`, `test/shop.test.mjs` |
| Custom API connector (DeepSeek): writes the engraving when the shop is allowed to use it, with a $3 cap in code. Without it, on any error or after a 5 s timeout, the shop uses written lines | `src/connectors.mjs`, `src/shop.mjs` |
| Automation: the night round, then back to sleep | `src/nightly.mjs` |
| Egress policy on the judge, inherited by every fork | `tools/deploy.sh` |

Forking from inside a Sprite works through the local bridge (`http://sprite.internal/v1/sprites/<name>/control/fork`). I found no documentation for that route, so it may change.

## Is the judge right?

I ran the judge on 100 strangers' public demos and checked its findings by eye. Of 164 findings, I checked 144 (all of them, except a random 25 of the "no preview image" ones that did not decide the trophy): 122 were right, 16 arguable and 6 wrong. The 6 wrong ones: 4 "claims with no proof", 1 "too much to read" and 1 "made-up users". The first round was worse: of 182 findings checked, 110 were right, 23 arguable and 49 wrong, mostly claims, made-up users, dead links and broken pages. Those mistakes led to the rule fixes in the judge. The same 100 sites were used to fix the rules and to measure again, so this is not a blind test. I only checked what it flagged, not what it missed. Totals are in `data/accuracy.json`; to rerun, put your own list of demo links in `research/demos.json` and run `node tools/accuracy.mjs run`, then `node tools/accuracy.mjs report`.

`https://participationtrophy-b6vdx.sprites.app/api/proof` counts every judge hired and every judge destroyed.

## What it checks

In this order: page broken, locked door, slow twice in a row, too much to read, dead links, no live page, built in a day, made-up users, claims with no proof, slides sideways on a phone, default page title, no preview image. The exact limits are in `src/verdict.mjs`. When it can't tell, it says so.

## Limits

- It judges the first screen, not the whole product. A clean result means nothing here would lose you a judge in the first ten seconds.
- A judge Sprite has no graphics card, so heavy 3D pages look slower to it. That's why "slow" needs two slow loads.
- 6 visits an hour per visitor and 250 a day. Results and photos are deleted after a day. Visitor addresses are never stored.

## Run it

```sh
cd judge && npm ci && npx playwright install chromium && cd ..
npm test
node src/server.mjs   # http://localhost:8080, the judge runs as a child process
```

Node 22 or newer. No build step.

## What is new and what isn't

All code was written on 31 December 2026 and 1 January 2027 for Fly.io Hack-mas. The loss history in `data/flops.json` is older: it is my own contest log. The reasons are my reading unless a judge said so. The trophies are my own Blender models (`tools/blender/trophies.py`).

MIT licence for the code. Fonts: Alfa Slab One and Work Sans under the SIL Open Font License 1.1 (`public/fonts/OFL.txt`), Yellowtail under the Apache License 2.0 (`public/fonts/Yellowtail-LICENSE.txt`).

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
5. Code picks the finding, and Pinecone (or plain word matching) picks the closest loss of mine. A language model (DeepSeek) can be allowed to write the engraving, the award and the clerk's one line, and nothing else; right now it is off. It never decides the finding or the loss, and any number, name or link that is not in the finding, any insult and any line too long is thrown out and replaced by a written line.

## How it uses Sprites

| What | Where |
|---|---|
| Fork, run in and destroy another Sprite with no token, through service grants matched by label | `src/driver.mjs` |
| A checkpoint as the clean judge every visit starts from | `tools/deploy.sh` |
| GitHub connector: reads public repos. The shop never holds the token, and private repos look exactly like missing ones | `src/connectors.mjs`, `test/shop.test.mjs` |
| Pinecone connector: picks the closest of my losses among those with the same reason. Median 82 ms from inside the Sprite. It agreed with plain word matching on 10 of 16 test cases; of the 6 where it differed, we read its pick as better or equal in 2 and claim nothing about the other 4. When it has no answer, word matching decides, and `/api/proof` counts both | `src/pinecone.mjs`, `src/shop.mjs` |
| Custom API connector (DeepSeek, `deepseek-v4-pro`): can write the engraving, with a $3 cap in code. **It is off right now** (`ENGRAVE=off`, written lines only) while the owner chooses; `ENGRAVE=clerk` lets it write only the clerk's line, `ENGRAVE=both` the award too. It is asked for three options and the first award and first clerk line that pass are used, each on its own. It is told to use only facts in the finding and to joke about the page, never the person; `checkLine` in `src/verdict.mjs` throws out anything with a number, name or link not in the finding, an insult or an exclamation mark. If DeepSeek refuses, runs out of credit or takes over 5 seconds, the shop uses written lines and the page says so | `src/connectors.mjs`, `src/shop.mjs` |
| Automation: the night round, then back to sleep | `src/nightly.mjs` |
| Egress policy on the judge, inherited by every fork | `tools/deploy.sh` |

One idea was tried and dropped: matching a whole project to my losses by overall resemblance made sense in only 5 of 20 tries, so the shop doesn't do it.

Forking from inside a Sprite works through the local bridge (`http://sprite.internal/v1/sprites/<name>/control/fork`). I found no documentation for that route, so it may change.

## Is the judge right?

The judge ran on 100 strangers' public demos, and an AI worker (the same Claude agent that wrote and fixed the rules) checked its findings by opening every screenshot, the page sources, the links and the commits. No person re-checked them all. Of 163 findings, it checked 143 (all of them, except a random 25 of the "no preview image" ones that did not decide the trophy): 121 were right, 16 arguable and 6 wrong. The 6 wrong ones: 4 "claims with no proof", 1 "too much to read" and 1 "made-up users". The first round was worse: of 182 findings checked, 110 were right, 23 arguable and 49 wrong, mostly "claims with no proof", "made-up users", "dead links" and "page broken". Those mistakes led to the rule fixes in the judge, made by the same AI worker. A later fix (a short phrase in quotes only names a thing) cost one right "made-up users" finding whose only evidence was a button called "Reset to Demo Data". The same 100 sites were used to fix the rules and to measure again, so this is not a blind test. Only what the judge flagged was checked, not what it missed. Totals are in `data/accuracy.json`; to rerun, put your own list of demo links in `research/demos.json` and run `node tools/accuracy.mjs run`, then `node tools/accuracy.mjs report`.

`https://participationtrophy-b6vdx.sprites.app/api/proof` counts every judge hired and every judge destroyed.

## What it checks

In this order: "page broken", "locked door", "slow twice in a row", "too much to read", "dead links", "no live page", "built in a day", "made-up users", "claims with no proof", "slides sideways on a phone", "default page title", "no preview image". The exact limits are in `src/verdict.mjs`. When it can't tell, it says so.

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

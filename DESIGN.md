# Design: Participation Trophy
- First screen's job: a judge sees a shelf of awful plastic trophies for real flops, laughs, pastes a link, and watches it get judged.
- Main action: "Judge it", which sends a cold judge to the link and engraves a trophy.
- Layout idea: the counter of a strip-mall trophy shop, 1987. Shelf on top, counter below, the clerk's order pad on the counter is the form.
- Reference: real US trophy-shop windows and Avon-style gift catalogues: walnut veneer, fluorescent tubes, starburst price tags, marble-look bases, script engraving.
- Top rival's first screen: https://but-wait-cakfq.sprites.app (one TV set, one input). Ours differs: a wall of real failures you can pick up, and the thing you leave with is a trophy about YOUR project.
- Colours: walnut #4A2C1A (shelf), burgundy #6E1423 (carpet, primary button), plastic gold #E9B213 (trophies, engraving plates), fluorescent cream #FFF7DC (wall light, paper), ink #22150D (text), ribbon blue #1746A2 (rosettes, links).
- Type: "Alfa Slab One" for shop signs only; "Yellowtail" for engraving only; "Work Sans" 400/600 for everything you read. Self-host the woff2 files. Minimum body size 16px, plates 15px.
- Signature: Blender-rendered trophies, one shared plastic material, twelve different toppers. Slightly crooked, visible mould lines, one is missing a figure's arm.
- Screenshot moment: the finished trophy with the visitor's own project name, standing on the counter beside a photo of what the judge saw.
- Motion: the fluorescent tube flickers once on load; trophies wobble when touched; engraving is drawn letter by letter. All off under prefers-reduced-motion.
- States: judging (a live order slip ticks through real steps with real times), clean (no trophy, the clerk is annoyed), couldn't open, shop busy, daily limit reached, phone.
- Not allowed: sweaters, knitting, GeoCities, marquee tags, Comic Sans, TV or shopping-channel styling, grandmas, fridges. Rivals own those.
- Voice: the clerk, a man who has engraved too many of these. Dry, short, kind underneath. Never insults a person, only the flop. No exclamation marks except in award names.
- Waivers: gold on walnut and script type break "clean UI" defaults on purpose; readable text always sits on cream.

```json ui-check
{"steps":[{"click":"role=button[name=\"Judge a sample\"]"}],"expect":{"selector":"#result"},"limitSeconds":60,"reason":"a real judge Sprite is forked and visits the page","progress":"#slip li"}
```

# Design: Participation Trophy
- First screen's job: a judge sees a big, silly, beautiful trophy for a real flop, laughs, pastes a link, and watches it get judged.
- Main action: "Judge it", which sends a cold judge to the link and engraves a trophy.
- Layout idea: a product launch for losing. Headline and link box left, one huge trophy in the middle, its story right, the whole collection in a strip along the bottom.
- Top rival's first screen: https://but-wait-cakfq.sprites.app (one TV set, one input). Ours differs: a set of real failures you can pick up, and the thing you leave with is a trophy about YOUR project.
- Colours: one deep field fills the screen and changes with the trophy: navy #1B3273, forest #14503F, plum #4A2262, teal #0E4C5C, indigo #322A74, graphite #2B2D35. Cream #FFF7E8 for text, gold #FFC83D for the main action and the selected trophy only, ink #15120E for text on light surfaces and the section below.
- Type: Bricolage Grotesque (variable, self-hosted) for everything. Headlines 800 with tight tracking, body 450. Minimum body size 16px, trophy labels 14px.
- Signature: the thing that went wrong IS the trophy (padlock, ghost, clock at midnight, medal cut in four), always with gold cup handles, a short gold stem and a white base that carries the name. Own Blender models, `tools/blender/`.
- Screenshot moment: the finished trophy with the visitor's own project name on its base, beside a photo of what the judge saw.
- Motion: a picked trophy drops in, the field changes colour, the waiting cup sways. All off under prefers-reduced-motion.
- States: judging (real steps with real times), clean (no trophy), couldn't open, shop busy, daily limit reached, phone.
- Not allowed: pastels, gradients as decoration, rows of rounded cards, all-caps labels, wood, foil, marble. Rivals own sweaters, GeoCities, TV-shopping and fridges.
- Voice: the clerk, a man who has engraved too many of these. Dry, short, kind underneath. Never insults a person, only the flop.

```json ui-check
{"steps":[{"click":"role=button[name=\"Judge a sample\"]"}],"expect":{"selector":"#result"},"limitSeconds":60,"reason":"a real judge Sprite is forked and visits the page","progress":"#slip li"}
```

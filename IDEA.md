# RushHour4 - Junction Fixer (idea v2)

## Pitch
You film the junction that jams every day. Gemini works out why it jams, proposes small realistic fixes, and tests each one on a traffic model of the real roads. You get back the fixes that actually help, with numbers.

## Example
Someone films 10 minutes of the evening jam at a junction. Gemini sees that right-turning cars queue past the short turn pocket and block the straight-through lane, so the straight lane only moves for half of each green. It proposes: lengthen the right-turn pocket, give right-turners a longer arrow phase, or ban the U-turn at peak. Each one runs on a simulation of that junction. The longer arrow phase cuts average wait from 140s to 85s; the U-turn ban barely changes anything, so it is dropped.

## Why this is different
The hackathon project I saw (and our current spec, `PRODUCT_DESIGN.md`) stops at "AI suggests a fix". The impact numbers are the model's guess. Here every fix is tested, and the number comes from the simulation, not the model.

## How it works
1. **Video in** - phone video of one junction (5-15 min of the jam).
2. **Gemini watches it** - counts vehicles per movement (left / straight / right), signal timings, queue lengths, and tags what goes wrong with timestamps (lane blocked, drop-off, bus pulling out, box blocked).
3. **Build the model** - pull the real junction from OpenStreetMap, convert it to a SUMO network, feed in the counts from step 2.
4. **Check the model** - the baseline run should jam in roughly the same way as the video. If it doesn't, it isn't worth testing fixes on yet.
5. **Propose fixes** - Gemini gives 3-5 small changes as structured edits SUMO can apply: signal timing, lane arrows, turn bans, pocket length, moving a bus stop or drop-off point.
6. **Test each fix** - run each one and compare against the baseline: average delay, max queue, cars through per hour.
7. **Show it** - a ranked list of fixes, a before/after replay of the simulation side by side with the video clip that shows the problem.

## Open questions
- Can Gemini count turning movements well enough from one phone angle, or do we need manual correction?
- Do we keep the citizen app as the way videos come in, or start with "upload a video" only?
- Which junction do we use for the demo?

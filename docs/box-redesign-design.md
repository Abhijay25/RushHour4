# Box redesign - design and test plan

Scope: a planner draws a box on the map. We work out why roads inside it jam, Gemini suggests small road changes, and each change is tested on a traffic model of the real roads in the box before we show it. Covers junction fixes, split roads, diversions and roadworks.

## How it works, in plain words

**Think of it as Google Maps for every driver at once.** Each driver in the box wants to get from where they enter to where they leave, and each picks the fastest route. When a road gets busy it gets slower, so some drivers switch to another road, until no driver can save time by switching. That balance is what traffic engineers call "equilibrium", and it is what we compute.

When we change a road (add a lane, close a road, add a split), every driver picks again. We compare before and after:
- **Total time** all drivers spend in the box. This is the main score.
- **Time per trip** for each start-to-end pair, so we can say "+40 seconds for drivers going to Clementi MRT".
- **New hotspots**: roads that were fine before and are near full after. This is how we catch a fix that just moves the jam.

**Example.** Commonwealth Ave West eastbound jams at the Clementi Ave 3 junction every evening.
1. The planner draws a box around the junction and the roads around it.
2. We load the real roads from OpenStreetMap, and today's speeds from LTA DataMall. The model shows the eastbound approach at 96% of its capacity.
3. "Where was this traffic going?" We look at which trips use the jammed road: 60% of it turns right into Clementi Ave 3.
4. Gemini suggests changes, for example:
   - **A. Longer right-turn arrow.** Total time -12%.
   - **B. Split road:** a slip road from Commonwealth Ave West to Clementi Ave 2, rejoining Clementi Ave 3 further up. Total time -18%, but the rejoin point goes from 50% to 97% full: a **new hotspot**, flagged red.
   - **C. Ban the left turn into a side road at peak.** Total time -1%, dropped as not worth it. (The model never allows U-turns, so "ban the U-turn" isn't on the menu.)
5. The planner sees the ranked list, and the map coloured by how full each road is, before and after.

**Roadworks** use the same steps. The change is "close this road" or "close one lane", and the result is the detour each driver takes and the extra minutes per trip. Gemini then suggests ways to make the detour faster (more green time on the detour, a temporary turn), and those are tested too.

**What Gemini does and doesn't do.** Gemini explains the cause, and picks changes from a fixed menu (below), filling in the details. It does not draw new roads freely. Our code applies the change to the model, and the model produces every number. Gemini never makes up an impact figure.

**Things we can't test** (shelters, crossings, lighting, "it's too hot here") can still be raised by residents or Gemini. They go in a separate "Other ideas, not tested" list and never in the ranked fixes.

## The traffic model

**Road network** (from OpenStreetMap through the Overpass API, cached per box):
- Junctions are nodes. Each direction of a road is a link, with length, lanes, speed limit and road type.
- Missing lanes default by road type (for example primary 2 per direction, residential 1). `oneway=yes` and `oneway=-1` are respected.
- Capacity per lane per hour by road type: expressway 2000, arterial 1800, minor 1200 cars. At a junction with lights, the approach capacity is multiplied by its share of green time (default 0.45).
- Where roads cross the box edge are the **entry and exit points**.

**How full a road is, and how slow** (the BPR formula, the standard one in traffic planning):

```
travel time = free-flow time x (1 + 0.15 x (flow / capacity)^4)
```

**Demand** (how many drivers go from each entry to each exit per hour):
1. Estimate the flow on each entry road from LTA speed bands. Slower than free flow means closer to capacity, using the Greenshields speed-density relationship. If there's no DataMall key or data, use a typical evening-peak value by road type.
2. Spread each entry's flow over the exits in proportion to exit capacity. No U-turns back out the same road.
3. If a video was uploaded for a junction in the box, its turn counts replace the estimate at that junction.
4. Scale all demand so the model's slowest roads match the slowest observed roads (calibration). Show the match on screen ("model vs LTA speeds") so the planner can see whether to trust it.

This is an estimate and we say so on screen. It's good enough to compare options against each other, which is what we use it for.

**Equilibrium:** the Frank-Wolfe method with BPR travel times. Stop when the gap is under 0.5% or after 200 rounds. A box of a few hundred links takes well under a second, so it can run on the server per request.

**The change menu** (what Gemini may propose; each one is validated before it runs):

| Change | Parameters | Model effect |
| --- | --- | --- |
| `signal_green_share` | junction, approach, new share (0.1-0.8) | approach capacity x new share / old share |
| `add_lane` / `remove_lane` | link, count (1) | capacity and lanes up or down |
| `ban_turn` / `allow_turn` | from link, to link | remove or add that movement |
| `split_road` | from node, to node (both existing, both in the box, straight-line distance under 600 m), lanes | new link of that length x 1.3 |
| `close_road` | link, or one lane of it | remove the link, or lower capacity |
| `reverse_lane_peak` | link | move 1 lane from the quiet direction to the busy one |

**Scores** for each change, against the baseline:
- Total time in the box (vehicle-hours). This sets the ranking.
- Time per trip, for the 5 biggest start-to-end pairs, and the worst-off pair.
- New hotspots: links that go from below 85% to above 90% full.
- A fix with any new hotspot is shown with a red warning, and is ranked below fixes without one when the totals are within 5%.

## How it fits together

1. **Draw the box** on a OneMap basemap (max 2 km x 2 km).
2. `POST /api/boxes` with `{ bbox, hour, uploadIds? }`. Loads the roads (from cache, or Overpass), the speeds, and the demand, then runs the baseline. Returns the road links as GeoJSON with how full each one is, the calibration match, and the jammed links with where their traffic goes.
3. `POST /api/boxes/:id/suggest`. Gemini gets the summary (jammed links, where their traffic goes, the video findings and resident notes) and returns a diagnosis plus 3-6 changes from the menu, as JSON. Invalid changes are dropped with the reason logged.
4. `POST /api/boxes/:id/test` with one change. Runs equilibrium with the change and returns the scores and the new map colours. The client tests all suggested changes in parallel.
5. **Optional agent loop** (for the Managed Agents prize): Gemini sees the results, may refine one change (for example a shorter slip road to avoid the hotspot), and tests it again. Max 2 rounds.
6. **Results screen**: the ranked list. Tapping a fix swaps the map between before and after, with new hotspots outlined in red.

**Code layout:** `src/sim/` is pure TypeScript with no network calls: `network.ts`, `osm.ts` (Overpass JSON to network), `demand.ts`, `assign.ts` (Frank-Wolfe), `changes.ts` (apply and validate the menu), `scores.ts`. `src/server/boxes.ts` holds the routes, and `src/server/suggest.ts` the Gemini call. The client gets a map page next to the upload flow.

## Tests to write first

**Equilibrium (`assign.ts`)**
- one road, one trip pair: all flow on that road, travel time from the BPR formula
- two identical parallel roads: flow splits 50/50 (within 1%)
- **Braess's paradox:** the textbook network (4000 drivers, two routes, then a zero-cost shortcut) goes from 65 to 80 minutes per driver. This proves we catch a "fix" that makes things worse.
- closing a road sends all its flow to the alternative
- converges under 0.5% gap on a 300-link grid in under 1s

**Road network (`osm.ts`)**
- `oneway=yes` gives one link, a two-way road gives two, `oneway=-1` reverses it
- missing `lanes` uses the road type default, and a lane count for both directions is split between them
- roads crossing the box edge become entry and exit points
- footpaths, service roads and private roads are left out

**Demand (`demand.ts`)**
- an entry at free-flow speed gets low flow, at a jam speed close to capacity
- no trips from an entry back out the same road
- video turn counts replace the estimate at that junction
- calibration scaling brings the model's slowest roads within 15% of the observed speed

**Changes (`changes.ts`)**
- each menu item changes the model as in the table
- `split_road` is rejected for nodes outside the box, distance over 600 m, or nodes not in the network
- an unknown change type or bad parameters from Gemini is rejected with a reason, and nothing crashes

**Scores (`scores.ts`)**
- a fix that creates a link over 90% that was under 85% is flagged as a new hotspot
- ranking puts a hotspot-free fix above a hotspot fix when totals are within 5%

**API (Overpass, DataMall and Gemini mocked)**
- `POST /api/boxes` rejects boxes over 2 km x 2 km
- the same box twice uses the cache, with no second Overpass call
- `suggest` returns only valid changes, plus the "not tested" list
- `test` returns scores for a valid change, and 400 for an invalid one

## What we can show by 3:30 (and what we can't)

- **Can:** draw a box over one prepared demo area, the baseline map, Gemini's diagnosis and changes, each one tested, before and after on the map, one flagged new hotspot, and a roadworks detour.
- **Shaky:** any box anywhere in Singapore. Overpass can be slow or rate limited, so we pre-cache the demo area.
- **Not today:** real origin-destination data, detailed signal timing, buses and pedestrians.

## Open questions
- LTA DataMall key: does anyone have one? Without it, speeds use typical values and the calibration step is weaker.
- Demo area: which junction? Ideally the one in the sample video, so the upload flow and the box connect.
- Map: OneMap basemap (official, needs attribution) or OpenStreetMap tiles?

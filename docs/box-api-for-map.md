# Box API for the LTA map

The Node server (`pnpm dev`, port 8080) runs the traffic model. The LTA map calls it after a box is drawn.

**Proxy:** in `lta-web/vite.config.ts`, send `/api/traffic` to the Python backend (8000) and every other `/api` path to 8080.

## 1. Load the box

`POST /api/boxes`

```json
{ "bbox": [minLng, minLat, maxLng, maxLat], "hour": 18, "ltaRoads": <the /api/traffic/heatmap?bbox=... response, as is> }
```

- `bbox` is the map's `BoundingBox` in that order. At most 2 km x 2 km.
- `hour` is optional (Singapore time, 0-23; defaults to now).
- `ltaRoads` is optional. Pass the heatmap response for the same bbox, unchanged; we read `avg_speed_kmh` from each LineString.

Returns:
- `boxId`
- `roads`: GeoJSON LineStrings, each with `linkId`, `name`, `vc` (how full: 1.0 = at capacity, colour from this), `speedKmh`, `lanes`
- `jams`: the worst roads, with `name`, `vc` and `goesTo` (where their traffic is heading)
- `calibration.usedLtaSpeeds`, `totalVehHours`, `uploadIds` (commuter videos used)

## 2. Ask Gemini for fixes

`POST /api/boxes/:boxId/suggest` with `{}` (or `{ "residentNotes": ["..."] }`).

Returns `suggestionId`, `diagnosis` (text), `changes` (each `id`, `title`, `why`, `change`), `notTested` (ideas the model can't test) and `dropped`.

## 3. Test every fix

`POST /api/boxes/:boxId/test-all` with `{ "suggestionId": "...", "refine": true }`.

Returns `results`, best first. Each has `title`, `why`, `score.totalVehHoursChangePct` (negative is better), `score.newHotspots` (roads that become jammed, outline red), `score.lostOds` (trips the change cuts off), and `roads` (the map colours after the change).

## 4. Commuter reports in the box

`GET /api/reports?bbox=minLng,minLat,maxLng,maxLat` returns `reports`: `uploadId`, `label`, `lat`, `lng` (rounded to about 100 m), `summary`, `createdAt`. Show them as pins.

# Upload flow - design and test plan

Scope: getting a junction video from the user's phone or laptop to Gemini, with a good experience. The diagnosis, simulation and fixes come later.

## The experience

**Example:** Mei stands on an overhead bridge and films the evening jam at a junction for 4 minutes. She opens the app on her phone, taps "Film or pick a video", and picks the clip. Straight away she sees a thumbnail, "4:12, 180 MB", and a slider to keep only the part with the jam. She drags it to 0:30-3:30, types "Clementi Ave 3 / Commonwealth Ave West" (optional), and under "What happens here?" holds the mic button and says "every weekday 6 to 7, the right-turn queue backs up past the bus stop" (optional; typing works too). Then she taps Upload. A progress bar fills, then "Checking the video...". A few seconds later: "Looks good: a 4-way junction with traffic lights, traffic clearly visible." She taps Continue.

**If something is wrong, say what to do next, not just what failed:**

| Situation | What the user sees |
| --- | --- |
| Not a video (photo, PDF) | "That's not a video. Pick an .mp4, .mov or .webm file." |
| Shorter than 30s | "Too short to see the jam. Film at least 30 seconds." |
| Kept section longer than 10 min | "Keep up to 10 minutes. Drag the slider to the worst part." |
| File over 1 GB | "That file is too big (1.4 GB). Trim it on your phone, or film a shorter clip." |
| Network drops during upload | Upload pauses, "Connection lost, retrying...", then continues from where it stopped |
| Gemini says it isn't a junction / traffic isn't visible / camera too shaky | The reason in plain words, plus a tip, e.g. "Hold the phone still, or rest it on the railing." Option to upload anyway |
| Gemini or server fails | "Something went wrong on our side." Retry button; the uploaded file is kept, so no re-upload |

**Context (all optional):** place name, a typed note, and a voice note (up to 2 min, recorded in the browser). Gemini also listens to the video's own audio, so talking while filming works too.

**Extras that matter for the demo:**
- A "Try our sample video" button, so judges can run the whole flow without filming anything.
- On phones, the picker also offers the camera (`accept="video/*"` with `capture`).
- Cancel at any point.

## How it works

**Cloud Run limits request bodies to 32 MB**, so the video cannot go through our server. The browser uploads straight to Cloud Storage, and Gemini reads it from there.

1. The browser checks type, size and duration locally (duration comes from a hidden `<video>` element's metadata). Nothing is uploaded until these pass.
2. `POST /api/uploads` with `{ video: { fileName, sizeBytes, mimeType, durationSec }, voice?: { sizeBytes, mimeType } }` returns `{ uploadId, videoUploadUrl, voiceUploadUrl? }`, each a resumable Cloud Storage upload session.
3. The browser uploads in chunks to those URLs, shows progress, and resumes after network drops.
4. `POST /api/uploads/:id/complete` with `{ startSec, endSec, place?, note? }`. The server calls Gemini (through Vertex AI, which reads `gs://` files directly) with the trim range passed as the video's start and end offsets, so there's no re-encoding. It's a cheap check at low frame rate, returning:
   ```json
   { "ok": true, "junctionType": "4-way signalised", "trafficVisible": true, "cameraStable": true, "problems": [] }
   ```
5. The browser shows the result. The stored upload becomes the input for the diagnosis step.

**States** (one reducer on the client, easy to test):
`idle -> selected -> uploading -> checking -> ready`, plus `rejected` (failed a local or Gemini check, with a reason) and `error` (retryable). Cancel returns to `idle` from any state.

**Stack (proposal):** one Cloud Run service. A TypeScript server (Fastify) serves the React (Vite) frontend and the API. Vitest for unit and API tests, Playwright for the end-to-end test. A TypeScript simulator fits the same stack later.

**Privacy:** videos may show faces and plates. Keep the bucket private, delete uploads after 7 days (a bucket lifecycle rule), and keep keys out of the repo.

## Tests to write first

Each line is one test, written before the code.

**Local checks (unit)**
- accepts mp4, mov and webm; rejects other MIME types with the "not a video" message
- rejects under 30s, accepts exactly 30s
- rejects a kept section over 10 min, accepts exactly 10 min
- rejects over 1 GB with the size in the message

**Upload state reducer (unit)**
- selecting a valid file moves idle -> selected with duration and a default trim of the whole clip (capped at 10 min)
- progress events update the percentage and never go backwards
- a network error during upload moves to "retrying", not error; three failed retries move to error
- cancel from any state returns to idle
- Gemini rejection moves to rejected with its reason; "upload anyway" moves to ready

**API (Cloud Storage and Gemini mocked)**
- `POST /api/uploads` rejects bad MIME type or size with 400, the same rules as the client
- `POST /api/uploads` returns an upload ID and a resumable URL for a private bucket path
- `complete` before the file exists in storage returns 409
- `complete` passes the trim range to Gemini as start and end offsets
- `complete` returns Gemini's check as JSON; malformed Gemini output returns a retryable error, not a crash

**End to end (Playwright, against the real deployment)**
- "Try our sample video" goes from idle to ready
- uploading the sample file with a trim reaches ready and shows the junction type
- uploading a photo shows the "not a video" message and makes no network call

## Open questions
- Is the stack OK with Abhijay (TypeScript everywhere)?
- Limits: 30s minimum, 10 min kept, 1 GB max. OK?
- Which video is the sample?

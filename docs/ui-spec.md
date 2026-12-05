# Upload flow - mobile UI spec (from Dieter)

Mockup of screens 2 and 3: on the Mac mini at `/Users/jeya/orca/projects/RushHour4/design-mockups/upload/index.html` (copy it into this repo at `design-mockups/upload/index.html`). Its CSS is the source of truth for look and feel.

## Layout rules (every screen)
- One column, 16px side padding. Top bar 56px: title left, Cancel as a text button right.
- The main action sits in a bottom bar pinned to the bottom (thumb reach): full width, 56px tall, padded for `env(safe-area-inset-bottom)`. Content scrolls above it.
- One amber main button per screen; other actions outlined or text. Tap targets at least 48px.
- When the main button is disabled, a red line directly above it says why. Use `aria-disabled`, not `disabled`.
- Inputs use 16px text (no iOS zoom). Use `100dvh`, not `100vh`.
- Respect `prefers-reduced-motion`: no stripes, spinners or blinking.

## 1. idle: Start
- Title "RushHour4", line: "Film the junction that jams every day. We'll check the clip is usable."
- Bottom bar amber **"Film or pick a video"**: a `<label>` around a hidden `<input type="file" accept="video/mp4,video/quicktime,video/webm,video/*">`. No `capture` attribute (it hides the gallery on iOS).
- Above it, outlined **"Try our sample video"**: goes to screen 2 with the sample loaded.
- Local check failures (not a video, under 30s, over 1 GB) show here as a red card above the buttons, copy from `upload-design.md` word for word. Main button stays enabled. (Reducer state: `rejected` with `canOverride: false`.)

## 2. selected: Your clip
- **Preview**: 16:9 poster, rounded, play button. Chip bottom left: "4:12 · 180 MB". Play plays only the kept range.
- **Trim**: label "Keep the part with the jam", range on the right in tabular numbers "0:30 to 3:30 (3:00)". A 56px filmstrip track; outside the range dimmed, kept range has a 3px amber frame. Two handles, 48px hit area, `role="slider"` with `aria-valuetext` ("3 minutes 30 seconds"); arrow keys 1s, Shift+arrow 10s. Ticks 0:00 and the full length. Hint "Keep 30 seconds to 10 minutes."
  - Default: whole clip, capped at 10:00.
  - Over 10 min: frame, handles and hint turn red, hint "Keep up to 10 minutes. Drag the slider to the worst part." Upload disabled, reason above it: "Keep 10 minutes or less to upload."
  - Handles can't get closer than 30s.
- **Place** (optional): input, placeholder "Road names or a landmark".
- **What happens here?** (optional): textarea, placeholder "When does it jam, and which lane backs up?", and a voice row:
  - Idle: round mic button, "Or say it", "Up to 2 minutes".
  - Recording: tap to start, tap to stop (not hold). Red stop button, "Recording" with a blinking dot, timer "0:12 / 2:00". Stops by itself at 2:00.
  - Saved: play, waveform, "Voice note · 0:18", delete (no confirmation).
  - Mic denied: "Microphone is off for this site. Type your note instead." and no button.
- Bottom bar amber **"Upload"** (`startUpload`).
- Cancel: back to idle. If anything was typed or recorded, confirm with a bottom sheet "Discard this clip?" [Keep editing] [Discard].

## 3. uploading
- Centred: clip row (72x48 thumbnail, place or file name, "0:30 to 3:30 · voice note"), big percentage "62%", "Keep this page open."
- Amber progress bar 12px, rounded, `role="progressbar"`. Under it "112 of 180 MB" left, "about 40s left" right (hidden until 3s of samples).
- **retrying**: bar becomes moving amber/dark stripes (still under reduced motion), time left "paused", line "Waiting for signal.", amber banner with spinner **"Connection lost, retrying..."** and "Try 2 of 3. It picks up from 62%, nothing is lost." Percentage never goes backwards.
- Bottom bar outlined **"Cancel upload"**. Below 90% no confirmation; at 90%+ confirm "Cancel upload?" [Keep uploading] [Cancel upload].
- After 3 failed tries: screen 7 (uploaded: false).

## 4. checking
- Same clip row. Animated scan bar or pulse, **"Checking the video..."**, grey "Gemini is looking for the junction and the traffic. This takes up to 20 seconds."
- After 20s add "Taking longer than usual."
- Bottom bar outlined "Cancel".

## 5. ready
- Green check, title **"Looks good"**.
- Card, three rows with icons: "Junction: 4-way signalised", "Traffic: clearly visible", "Camera: steady". A false row is amber with "No".
- Summary: "Looks good: a 4-way junction with traffic lights, traffic clearly visible."
- If reached via "upload anyway": instead of the card, amber note "You chose to use this clip anyway. Results may be less accurate."
- Bottom bar amber **"Continue"**.

## 6. rejected (Gemini, canOverride: true)
- Amber warning icon, title **"This clip may not work"**.
- Each item in `problems` is a row: reason bold, then the tip.
- Bottom bar amber **"Pick another video"** (to idle), text button **"Upload anyway"** (`uploadAnyway`).

## 7. error
- Red icon, title **"Something went wrong on our side."**
- `uploaded` true: "Your video is saved, so you won't need to upload it again." False: "The upload didn't finish. Check your signal and try again."
- Bottom bar amber **"Try again"** (`retry`), text button "Start over" (cancel). If not retryable: only "Start over" as the amber button.

## Visual tokens
System font stack, monospace for numbers. Amber = main action, green = ready, amber = waiting, red = stop/errors. Warm grey surfaces.

```css
:root{
  --font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-num: ui-monospace, "SF Mono", Menlo, monospace;
  --fs-xs:12px; --fs-sm:14px; --fs-md:16px; --fs-lg:20px; --fs-xl:26px;
  --lh-tight:1.2; --lh:1.45;
  --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:24px; --sp-6:32px;
  --radius-sm:10px; --radius:16px; --radius-pill:999px;
  --tap:48px; --tap-main:56px;
  --bg:#F6F5F1; --surface:#FFFFFF; --surface-2:#EEEDE7; --border:#DEDCD3;
  --text:#16171A; --text-2:#5C5F66; --text-3:#8A8D94;
  --accent:#FFB020; --accent-press:#E89B0C; --on-accent:#16171A;
  --focus:#2F6BFF;
  --go:#0E8A5F; --go-bg:#E3F4EC;
  --wait:#B26B00; --wait-bg:#FFF1D6;
  --stop:#C8321F; --stop-bg:#FCE7E3;
  --scrim:rgba(0,0,0,.55);
  --shadow: 0 -6px 20px rgba(0,0,0,.06);
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0F1013; --surface:#1A1B20; --surface-2:#24262C; --border:#30323A;
    --text:#F2F2F0; --text-2:#A9ACB3; --text-3:#7B7E86;
    --accent:#FFB82E; --accent-press:#F0A515; --on-accent:#16171A;
    --focus:#6E9BFF;
    --go:#3DD39A; --go-bg:#11281F;
    --wait:#FFC861; --wait-bg:#2E2410;
    --stop:#FF7A66; --stop-bg:#331512;
    --shadow: 0 -6px 20px rgba(0,0,0,.4);
  }
}
```
Spacing: 24px between sections, 8px label to field. Titles 20px bold, big percentage 26px extra-bold, body 16px, hints 14px in `--text-2`.

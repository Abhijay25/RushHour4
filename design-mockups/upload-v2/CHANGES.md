# RushHour4 v2: what to change

Mockup: `design-mockups/upload-v2/index.html`. The top bar switches screens, width (390/320) and theme. Tokens are unchanged, and the token block in the mockup is a copy of `styles.css`.

## Every screen (styles.css, Screens.tsx `Screen`)
1. **Bug: the bottom bar floats mid-page on long screens** (you can see it on Why it jams). `.screen` is 100dvh, but `.scroll` grows past it, so the sticky bar ends up in the middle of the content. Fix: `.scroll{min-height:0}` (the mockup calls it `.body`), and drop `position:sticky` from `.screen .bar`, since the bar is a normal flex child.
2. Top bar: title centred, 17px bold; the back or cancel action on the left. `.topbar` becomes three columns: `.side`, `h1{flex:1;text-align:center}`, `.side`. On result screens the left action is "Back", not "Cancel" (Diagnosis `onCancel` label).
3. Bar: `background:var(--bg)` with a 1px top border instead of a white panel with a shadow. It reads as part of the page in dark mode.
4. The secondary action on Start, Ready, Rejected and Error is an underlined text link under the main button (`.textbtn.accent`), not a second full-size button. That leaves one big target in the thumb zone.
5. Inputs: 52px tall with a 1.5px border, and the border turns `--text` on focus. Labels are 16px bold, up from 14px.

## 1 Start (`IdleScreen`)
- The screen is two buttons and a lot of empty space. Add an illustration, then the title "Show us the junction that jams", a lead line, and 3 numbered steps. The copy is in the mockup.
- The main button gets the camera icon. "Try our sample video" becomes a text link.

## 2 Your clip (`SelectedScreen`, `TrimSlider`, new `PlaceSearch`)
- **Place becomes "Where is this junction?"**, moved up to sit right under the video, because it's what planners search by. Optional, with the hint "Planners find your report by this place. Optional."
  - Search input with a search icon (`role=combobox`, `aria-autocomplete=list`, `enterkeyhint=search`) and a clear button.
  - Results in a list under the input: up to 5 OneMap results, 60px rows, the name in bold with the typed text underlined in amber, and the address and postal code in grey. Call OneMap `/api/common/elastic/search?searchVal=…&returnGeom=Y&getAddrDetails=Y` with a 250 ms debounce once 2 or more characters are typed. OneMap returns UPPER CASE, so convert names to title case ("CLEMENTI AVENUE 3" becomes "Clementi Avenue 3").
  - Picking a result shows a green "picked" card with the name, the area and postal code, and a "Change" button. Store `{ label, postal, lat, lng }`.
  - "Use my location" (a text button with an icon, 48px) under the input while it's empty. While it works: a spinner and "Finding where you are...". Then reverse-geocode with OneMap and show the same picked card. If permission is denied: "Location is off for this site. Search for the road instead." (in the hint's place).
  - No results: one row reading "No Singapore address matches "xyz". Try a road name or a postal code." OneMap down: "Can't search addresses right now. Type the place instead.", and keep the typed text as the label with no lat/lng.
  - On focus, `scrollIntoView({block:"start"})` on the field, so the results show above the keyboard.
- **Trim**: handles 22×66 with a grip line and a 56×72 hit area, up from 14×40. Track 60px, with 14px padding on each side so the handles don't clip at the edges. The range shows as plain grey text "0:30 to 3:30 · 3 min" instead of bold monospace that wraps at 320.
- Size chip: "0 MB" shows for small clips. Show one decimal place under 10 MB ("0.4 MB").
- The voice row is one full-width button with the hint "Tap to record, up to 2 minutes".

## 3 Uploading and 4 Checking
- The percentage is 48px extra-bold, the track 14px. The clip row is a card. Otherwise no change.

## 5 Ready, 6 Rejected, 7 Error
- Status icon 64px, then the headline (26px, 800 weight), then the lead line. Ready's check rows are 56px with the label on the left and the value bold on the right.
- The Ready button says "See why it jams", since that's what happens next.
- Rejected: each problem shows bold, with the tip under it.

## 8 Why it jams (`DiagnosisScreen`)
- Video sticky at the top (`.stickyvid{position:sticky;top:0}`), so tapping a moment plays it without scrolling away.
- An "In short" card with an amber left edge: the summary at 19px bold, with the confidence pill in its header.
- A "2 causes" section label. Each cause is a numbered card (amber number badge) with an h3 and the explanation in grey.
- Evidence becomes full-width "moment" buttons, 56px tall: an amber "▶ 0:03" pill plus the text. The whole row is the tap target, not a 32px chip.
- The table becomes stacked bars: "Vehicles in 30 seconds" (not "per 0.5 minutes"), one bar per approach split left/straight/right with counts inside, the total on the right, and a legend. It doesn't scroll sideways at 320.
- Traffic lights: two stat tiles ("120 s Full cycle", "40 s Green, from the bottom") instead of monospace sentences.
- Bar: "Check another video" stays secondary.

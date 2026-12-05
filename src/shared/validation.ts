// Checks shared by the phone (before uploading) and the server (never trust the client).

export const LIMITS = {
  minSec: 30,
  maxKeptSec: 600,
  maxBytes: 1024 ** 3,
  maxVoiceBytes: 20 * 1024 ** 2,
  maxVoiceSec: 120,
  maxNoteChars: 1000,
} as const;

export const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

export const VOICE_TYPES: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
};

export type Check = { ok: true } | { ok: false; message: string };

const ok: Check = { ok: true };
const fail = (message: string): Check => ({ ok: false, message });

/** "audio/webm;codecs=opus" -> "audio/webm" */
export const baseMime = (mime: string) => mime.split(";")[0].trim().toLowerCase();

export function checkVideoType(mime: string): Check {
  return baseMime(mime) in VIDEO_TYPES ? ok : fail("That's not a video. Pick an .mp4, .mov or .webm file.");
}

export function checkDuration(sec: number): Check {
  return sec >= LIMITS.minSec ? ok : fail("Too short to see the jam. Film at least 30 seconds.");
}

export function checkKeptRange(startSec: number, endSec: number): Check {
  const kept = endSec - startSec;
  if (!(startSec >= 0) || !(kept > 0)) return fail("The end of the clip must come after the start.");
  if (kept < LIMITS.minSec) return fail("Keep at least 30 seconds so the jam is visible.");
  if (kept > LIMITS.maxKeptSec) return fail("Keep up to 10 minutes. Drag the slider to the worst part.");
  return ok;
}

export function checkSize(bytes: number): Check {
  if (bytes <= LIMITS.maxBytes) return ok;
  const gb = (bytes / 1024 ** 3).toFixed(1);
  return fail(`That file is too big (${gb} GB). Trim it on your phone, or film a shorter clip.`);
}

export function checkVoice(voice: { mimeType: string; sizeBytes: number }): Check {
  if (!(baseMime(voice.mimeType) in VOICE_TYPES)) return fail("That voice note format isn't supported.");
  if (voice.sizeBytes > LIMITS.maxVoiceBytes) return fail("That voice note is too long. Keep it under 2 minutes.");
  return ok;
}

/** First failing check, or ok. */
export function firstFailure(...checks: Check[]): Check {
  return checks.find((c) => !c.ok) ?? ok;
}

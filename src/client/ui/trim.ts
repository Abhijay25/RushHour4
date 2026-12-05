import { LIMITS } from "../../shared/validation";

export type Trim = { startSec: number; endSec: number };
export type Handle = "start" | "end";

/** Moves one handle, keeping it inside the clip and at least the minimum length from the other. */
export function moveHandle(trim: Trim, handle: Handle, toSec: number, durationSec: number): Trim {
  const sec = Math.round(toSec);
  if (handle === "start") {
    return { ...trim, startSec: Math.max(0, Math.min(sec, trim.endSec - LIMITS.minSec)) };
  }
  return { ...trim, endSec: Math.min(durationSec, Math.max(sec, trim.startSec + LIMITS.minSec)) };
}

/** Which handle a press at this second grabs: the nearer one, so close handles split the space between them. */
export function pickHandle(sec: number, trim: Trim): Handle {
  return sec <= (trim.startSec + trim.endSec) / 2 ? "start" : "end";
}

/** 252 -> "4:12" */
export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 210 -> "3 minutes 30 seconds" */
export function spokenTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m} ${m === 1 ? "minute" : "minutes"} ${r} ${r === 1 ? "second" : "seconds"}`;
}

/** Bytes -> "180 MB", or "0.4 MB" under 10 MB */
export function megabytes(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  return mb < 10 ? `${Math.floor(mb * 10) / 10} MB` : `${Math.round(mb)} MB`;
}

/** 180 -> "3 min", 169 -> "2 min 49 s", 45 -> "45 s" */
export function keptLength(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m === 0) return `${r} s`;
  return r === 0 ? `${m} min` : `${m} min ${r} s`;
}

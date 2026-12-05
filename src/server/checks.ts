import { createHash } from "node:crypto";

/** What uploads/{id}/check.json holds besides the check itself. postal, lat and lng are set when the commuter picked a place. */
export type StoredCheck = { startSec: number; endSec: number; note?: string; place?: string; postal?: string; lat?: number; lng?: number };

export const checkPath = (id: string) => `uploads/${id}/check.json`;

/** One file per check, so a new check never gets an old answer and an older run can't overwrite a newer one. */
export const diagnosisPath = (id: string, key: string) => `uploads/${id}/diagnosis-${key}.json`;

/** Identifies one check of an upload: checking again with another trim, note or place gives a new key. */
export function checkKey(c: StoredCheck): string {
  const parts: unknown[] = [c.startSec, c.endSec, c.note ?? "", c.place ?? ""];
  // Only added when present, so keys of checks saved without a location stay the same.
  if (typeof c.lat === "number" && typeof c.lng === "number") parts.push(c.lat, c.lng);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

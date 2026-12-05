// Address suggestions and the phone's location for the place field.

/** postal is "" for places without one (roads, junctions, the phone's location). */
export type Place = { label: string; postal: string; lat: number; lng: number };

export const MIN_QUERY_CHARS = 2;
export const SEARCH_DEBOUNCE_MS = 250;
const LOCATE_TIMEOUT_MS = 10_000;

/** Same rough box as the server, so a location it would refuse is never sent. */
const inSingapore = (lat: number, lng: number) => lat >= 1.15 && lat <= 1.48 && lng >= 103.6 && lng <= 104.1;

export const shouldSearch = (text: string) => text.trim().length >= MIN_QUERY_CHARS;

const isPlace = (v: unknown): v is Place => {
  const p = v as Place;
  return typeof p === "object" && p !== null && typeof p.label === "string" && typeof p.postal === "string" && Number.isFinite(p.lat) && Number.isFinite(p.lng);
};

/** Suggestions for the text, or [] when the lookup fails: the typed text still works as a place. */
export async function searchPlaces(text: string, signal?: AbortSignal): Promise<Place[]> {
  try {
    const res = await fetch(`/api/places?q=${encodeURIComponent(text.trim())}`, { signal });
    if (!res.ok) return [];
    const body: unknown = await res.json();
    const places = (body as { places?: unknown })?.places;
    return Array.isArray(places) ? places.filter(isPlace) : [];
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  }
}

export type LocateResult = { ok: true; lat: number; lng: number } | { ok: false; reason: "denied" | "failed" };

export const canLocate = () => typeof navigator !== "undefined" && !!navigator.geolocation;

/** The phone's position. Outside Singapore counts as failed, since the server only takes Singapore places. */
export function locate(geo: Geolocation = navigator.geolocation): Promise<LocateResult> {
  return new Promise((resolve) => {
    geo.getCurrentPosition(
      ({ coords }) =>
        resolve(inSingapore(coords.latitude, coords.longitude) ? { ok: true, lat: coords.latitude, lng: coords.longitude } : { ok: false, reason: "failed" }),
      (err) => resolve({ ok: false, reason: err.code === err.PERMISSION_DENIED ? "denied" : "failed" }),
      { enableHighAccuracy: true, timeout: LOCATE_TIMEOUT_MS, maximumAge: 60_000 },
    );
  });
}

export const LOCATE_MESSAGES = {
  denied: "Location is off. Type the place instead.",
  failed: "Couldn't find you. Type the place instead.",
} as const;

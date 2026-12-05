import type { FastifyInstance } from "fastify";

export type Place = { label: string; lat: number; lng: number };

export interface PlaceSearch {
  search(query: string): Promise<Place[]>;
}

/** A rough box around Singapore. */
export const SINGAPORE = { minLat: 1.15, maxLat: 1.48, minLng: 103.6, maxLng: 104.1 } as const;

export const inSingapore = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) &&
  lat >= SINGAPORE.minLat && lat <= SINGAPORE.maxLat && lng >= SINGAPORE.minLng && lng <= SINGAPORE.maxLng;

export const MIN_QUERY_CHARS = 3;
const MAX_QUERY_CHARS = 100;
const MAX_RESULTS = 5;
const MAX_CACHED = 500;
const ONEMAP_SEARCH = "https://www.onemap.gov.sg/api/common/elastic/search";

type Fetch = typeof fetch;

/** OneMap's answer, trimmed to what we use. Coordinates come as strings. */
type OneMapResult = { ADDRESS?: unknown; SEARCHVAL?: unknown; LATITUDE?: unknown; LONGITUDE?: unknown };

export function toPlaces(body: unknown): Place[] {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new Error("OneMap answer has no results list");
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const r of results as OneMapResult[]) {
    const label = typeof r?.ADDRESS === "string" && r.ADDRESS.trim() ? r.ADDRESS.trim() : typeof r?.SEARCHVAL === "string" ? r.SEARCHVAL.trim() : "";
    const lat = Number(r?.LATITUDE);
    const lng = Number(r?.LONGITUDE);
    if (!label || seen.has(label) || !inSingapore(lat, lng)) continue;
    seen.add(label);
    places.push({ label, lat, lng });
    if (places.length === MAX_RESULTS) break;
  }
  return places;
}

/** OneMap search with a timeout and an in-memory cache per query. Failed lookups are not cached. */
export function createPlaceSearch(opts: { fetch: Fetch; timeoutMs?: number }): PlaceSearch {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const cache = new Map<string, Place[]>();
  return {
    async search(query) {
      const key = query.trim().toLowerCase();
      const hit = cache.get(key);
      if (hit) return hit;
      const url = `${ONEMAP_SEARCH}?searchVal=${encodeURIComponent(query.trim())}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
      const res = await opts.fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`OneMap answered ${res.status}`);
      const places = toPlaces(await res.json());
      if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
      cache.set(key, places);
      return places;
    },
  };
}

const CANNED: Place[] = [
  { label: "3155 COMMONWEALTH AVENUE WEST CLEMENTI MRT STATION SINGAPORE 129588", lat: 1.3151, lng: 103.7652 },
  { label: "CLEMENTI AVENUE 3 / COMMONWEALTH AVENUE WEST", lat: 1.3139, lng: 103.7647 },
  { label: "3155 COMMONWEALTH AVENUE WEST THE CLEMENTI MALL SINGAPORE 129588", lat: 1.3149, lng: 103.7642 },
  { label: "CLEMENTI AVENUE 2 / CLEMENTI ROAD", lat: 1.3178, lng: 103.7699 },
];

/** For FAKE_CLOUD: a few Clementi places, no network. */
export function createFakePlaceSearch(): PlaceSearch {
  return { search: async () => CANNED.map((p) => ({ ...p })) };
}

export function registerPlaces(app: FastifyInstance, places: PlaceSearch) {
  app.get<{ Querystring: { q?: unknown } }>("/api/places", async (req, reply) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q.length < MIN_QUERY_CHARS) return reply.code(400).send({ message: `Type at least ${MIN_QUERY_CHARS} characters.` });
    if (q.length > MAX_QUERY_CHARS) return reply.code(400).send({ message: "That search is too long." });
    try {
      return { places: await places.search(q) };
    } catch (err) {
      req.log.error({ errName: err instanceof Error ? err.name : typeof err }, "place search failed");
      return reply.code(502).send({ message: "Something went wrong on our side.", retryable: true });
    }
  });
}

export type GivenPlace = { label: string; lat?: number; lng?: number };

/** The place the commuter gave to /complete: typed text, or a picked place with coordinates. */
export function parseGivenPlace(raw: unknown): { ok: true; place: GivenPlace } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, place: { label: "" } };
  if (typeof raw === "string") return { ok: true, place: { label: raw.slice(0, 200).trim() } };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "place must be text or {label, lat, lng}." };
  const { label, lat, lng } = raw as Record<string, unknown>;
  if (typeof label !== "string" || typeof lat !== "number" || typeof lng !== "number") {
    return { ok: false, message: "place must be text or {label, lat, lng}." };
  }
  if (!inSingapore(lat, lng)) return { ok: false, message: "That place is outside Singapore." };
  return { ok: true, place: { label: label.slice(0, 200).trim(), lat, lng } };
}

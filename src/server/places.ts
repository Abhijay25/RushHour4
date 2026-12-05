import type { FastifyInstance } from "fastify";

/** postal is the 6-digit postal code, or "" when the place has none (a road or a junction). */
export type Place = { label: string; postal: string; lat: number; lng: number };

export interface PlaceSearch {
  search(query: string): Promise<Place[]>;
}

/** A rough box around Singapore. */
export const SINGAPORE = { minLat: 1.15, maxLat: 1.48, minLng: 103.6, maxLng: 104.1 } as const;

export const inSingapore = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) &&
  lat >= SINGAPORE.minLat && lat <= SINGAPORE.maxLat && lng >= SINGAPORE.minLng && lng <= SINGAPORE.maxLng;

export const MIN_QUERY_CHARS = 2;
const MAX_QUERY_CHARS = 100;
const MAX_RESULTS = 5;
const MAX_CACHED = 500;
const ONEMAP_SEARCH = "https://www.onemap.gov.sg/api/common/elastic/search";
const NOMINATIM_SEARCH = "https://nominatim.openstreetmap.org/search";

type Fetch = typeof fetch;

/** OneMap's answer, trimmed to what we use. Coordinates come as strings. */
type OneMapResult = { ADDRESS?: unknown; SEARCHVAL?: unknown; POSTAL?: unknown; LATITUDE?: unknown; LONGITUDE?: unknown };

/** Short forms that stay in capitals when OneMap's capitals are title-cased. */
const ACRONYMS = new Set(["MRT", "LRT", "HDB", "NTU", "NUS", "SMU", "SIT", "ITE", "CTE", "PIE", "AYE", "BKE", "ECP", "KJE", "KPE", "MCE", "SLE", "TPE", "NSC"]);

/** "3155 COMMONWEALTH AVENUE WEST CLEMENTI MRT STATION" -> "3155 Commonwealth Avenue West Clementi MRT Station" */
export function titleCase(text: string): string {
  return text.toLowerCase().replace(/[a-z0-9']+/g, (w) => {
    const upper = w.toUpperCase();
    if (ACRONYMS.has(upper) || /\d/.test(w)) return upper;
    return w[0].toUpperCase() + w.slice(1);
  });
}

export function toPlaces(body: unknown): Place[] {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new Error("OneMap answer has no results list");
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const r of results as OneMapResult[]) {
    const raw = typeof r?.ADDRESS === "string" && r.ADDRESS.trim() ? r.ADDRESS.trim() : typeof r?.SEARCHVAL === "string" ? r.SEARCHVAL.trim() : "";
    const label = titleCase(raw);
    const postal = typeof r?.POSTAL === "string" && /^\d{6}$/.test(r.POSTAL) ? r.POSTAL : "";
    const lat = Number(r?.LATITUDE);
    const lng = Number(r?.LONGITUDE);
    if (!label || seen.has(label) || !inSingapore(lat, lng)) continue;
    seen.add(label);
    places.push({ label, postal, lat, lng });
    if (places.length === MAX_RESULTS) break;
  }
  return places;
}

/** OneMap search with a timeout and an in-memory cache per query. Failed lookups are not cached. */
type NominatimResult = { display_name?: unknown; lat?: unknown; lon?: unknown; address?: { postcode?: unknown } };

/** Nominatim (OpenStreetMap) results as places. Drops the district, region and country tail of each label. */
export function toNominatimPlaces(body: unknown): Place[] {
  if (!Array.isArray(body)) throw new Error("Nominatim answer is not a list");
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const r of body as NominatimResult[]) {
    if (typeof r?.display_name !== "string") continue;
    const postcode = typeof r.address?.postcode === "string" ? r.address.postcode : "";
    const postal = /^\d{6}$/.test(postcode) ? postcode : "";
    const parts = r.display_name.split(",").map((x) => x.trim())
      .filter((x) => x && x !== postal && !/^(Singapore|Central|West|East|North|North-East) Region$|^Singapore$/.test(x));
    const label = [...parts.slice(0, 4), postal && `Singapore ${postal}`].filter(Boolean).join(", ");
    const lat = Number(r.lat);
    const lng = Number(r.lon);
    if (!label || seen.has(label) || !inSingapore(lat, lng)) continue;
    seen.add(label);
    places.push({ label, postal, lat, lng });
    if (places.length === MAX_RESULTS) break;
  }
  return places;
}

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
      let places: Place[];
      if (res.ok) {
        places = toPlaces(await res.json());
      } else {
        // OneMap now asks for a token; OpenStreetMap's search needs none.
        const q = `${NOMINATIM_SEARCH}?q=${encodeURIComponent(query.trim())}&countrycodes=sg&format=jsonv2&addressdetails=1&limit=${MAX_RESULTS}`;
        const alt = await opts.fetch(q, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "RushHour4-hackathon-demo" } });
        if (!alt.ok) throw new Error(`OneMap answered ${res.status}, Nominatim ${alt.status}`);
        places = toNominatimPlaces(await alt.json());
      }
      if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
      cache.set(key, places);
      return places;
    },
  };
}

const CANNED: Place[] = [
  { label: "3155 Commonwealth Avenue West Clementi MRT Station Singapore 129588", postal: "129588", lat: 1.3151, lng: 103.7652 },
  { label: "Clementi Avenue 3 / Commonwealth Avenue West", postal: "", lat: 1.3139, lng: 103.7647 },
  { label: "3155 Commonwealth Avenue West The Clementi Mall Singapore 129588", postal: "129588", lat: 1.3149, lng: 103.7642 },
  { label: "Clementi Avenue 2 / Clementi Road", postal: "", lat: 1.3178, lng: 103.7699 },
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

export type GivenPlace = { label: string; postal?: string; lat?: number; lng?: number };

/** The place the commuter gave to /complete: typed text, or a picked place {label, postal, lat, lng}. */
export function parseGivenPlace(raw: unknown): { ok: true; place: GivenPlace } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, place: { label: "" } };
  if (typeof raw === "string") return { ok: true, place: { label: raw.slice(0, 200).trim() } };
  const shape = "place must be text or {label, postal, lat, lng}.";
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: shape };
  const { label, postal, lat, lng } = raw as Record<string, unknown>;
  if (typeof label !== "string" || typeof lat !== "number" || typeof lng !== "number") return { ok: false, message: shape };
  if (postal !== undefined && !(typeof postal === "string" && /^(\d{6})?$/.test(postal))) {
    return { ok: false, message: "postal must be a 6-digit postal code or empty." };
  }
  if (!inSingapore(lat, lng)) return { ok: false, message: "That place is outside Singapore." };
  return { ok: true, place: { label: label.slice(0, 200).trim(), postal: postal ?? "", lat, lng } };
}

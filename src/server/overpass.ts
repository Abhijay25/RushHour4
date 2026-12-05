import type { Network } from "../sim/network";
import type { BBox } from "../sim/changes";
import { distanceM, networkFromOverpass, type OverpassJson } from "../sim/osm";
import type { Storage } from "./storage";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const TIMEOUT_MS = 25_000;
const MAX_SIDE_M = 2000;
const ROADS = "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)(_link)?$";

export type OverpassDeps = { fetch: typeof fetch; storage: Pick<Storage, "readJson" | "writeJson"> };

export class BoxTooLargeError extends Error {}

const round = (b: BBox) => b.map((v) => +v.toFixed(4)) as BBox;
/** Overpass order: south, west, north, east. */
const bboxText = ([west, south, east, north]: BBox) => [south, west, north, east].map((v) => v.toFixed(4)).join(",");

export const cachePath = (b: BBox) => `boxes/osm/${bboxText(b)}.json`;

function overpassQuery(b: BBox): string {
  return [
    "[out:json][timeout:25];",
    `way["highway"~"${ROADS}"](${bboxText(b)})->.roads;`,
    '(.roads; node(w.roads)["highway"="traffic_signals"]; rel(bw.roads)["type"="restriction"];);',
    "out body;",
    ".roads >;",
    "out skel qt;",
  ].join("\n");
}

function checkBox(bbox: BBox) {
  const [west, south, east, north] = bbox;
  const b = { west, south, east, north };
  if (!bbox.every(Number.isFinite) || b.north <= b.south || b.east <= b.west) {
    throw new Error("The box needs south < north and west < east.");
  }
  const midLat = (b.south + b.north) / 2;
  const width = distanceM({ lat: midLat, lng: b.west }, { lat: midLat, lng: b.east });
  const height = distanceM({ lat: b.south, lng: b.west }, { lat: b.north, lng: b.west });
  if (width > MAX_SIDE_M || height > MAX_SIDE_M) {
    throw new BoxTooLargeError(`The box is ${Math.round(width)} m x ${Math.round(height)} m; the most is 2000 m x 2000 m.`);
  }
}

/** The roads in a box, from the cached Overpass answer when there is one. */
export async function loadBoxNetwork(bbox: BBox, deps: OverpassDeps): Promise<Network> {
  checkBox(bbox);
  const box = round(bbox);
  const path = cachePath(box);
  const cached = await deps.storage.readJson<OverpassJson>(path);
  if (cached) return networkFromOverpass(cached, box);

  const res = await deps.fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "RushHour4-hackathon" },
    body: new URLSearchParams({ data: overpassQuery(box) }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Overpass answered ${res.status}.`);
  const json = (await res.json()) as OverpassJson;
  if (!Array.isArray(json?.elements)) throw new Error("Overpass answered without elements.");
  // Build first, so an answer we cannot read is never cached.
  const net = networkFromOverpass(json, box);
  await deps.storage.writeJson(path, json);
  return net;
}

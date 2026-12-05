import type { Network } from "../sim/network";
import { distanceM, networkFromOverpass, type BBox, type OverpassJson } from "../sim/osm";
import type { Storage } from "./storage";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const TIMEOUT_MS = 25_000;
const MAX_SIDE_M = 2000;
const ROADS = "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)(_link)?$";

export type OverpassDeps = { fetch: typeof fetch; storage: Pick<Storage, "readJson" | "writeJson"> };

export class BoxTooLargeError extends Error {}

const round = (b: BBox): BBox => ({
  south: +b.south.toFixed(4), west: +b.west.toFixed(4), north: +b.north.toFixed(4), east: +b.east.toFixed(4),
});
const bboxText = (b: BBox) => [b.south, b.west, b.north, b.east].map((v) => v.toFixed(4)).join(",");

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

function checkBox(b: BBox) {
  if (![b.south, b.west, b.north, b.east].every(Number.isFinite) || b.north <= b.south || b.east <= b.west) {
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
  let json = await deps.storage.readJson<OverpassJson>(path);
  if (!json) {
    const res = await deps.fetch(OVERPASS_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "RushHour4-hackathon" },
      body: new URLSearchParams({ data: overpassQuery(box) }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Overpass answered ${res.status}.`);
    json = (await res.json()) as OverpassJson;
    if (!Array.isArray(json?.elements)) throw new Error("Overpass answered without elements.");
    await deps.storage.writeJson(path, json);
  }
  return networkFromOverpass(json, box);
}

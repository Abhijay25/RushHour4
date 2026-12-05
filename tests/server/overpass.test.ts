import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BoxTooLargeError, cachePath, loadBoxNetwork, OVERPASS_URL, type OverpassDeps } from "../../src/server/overpass";
import type { BBox } from "../../src/sim/osm";

const fixtureText = readFileSync(new URL("../fixtures/overpass-small.json", import.meta.url), "utf8");
const box: BBox = { south: 1.31, west: 103.76, north: 1.32, east: 103.77 };

function deps(response: () => Response = () => new Response(fixtureText, { status: 200 })) {
  const store = new Map<string, unknown>();
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response());
  const storage = {
    readJson: vi.fn(async <T>(path: string) => (store.has(path) ? (store.get(path) as T) : null)),
    writeJson: vi.fn(async (path: string, data: unknown) => void store.set(path, data)),
  };
  return { fetch, storage, store, d: { fetch, storage } as unknown as OverpassDeps };
}

describe("loadBoxNetwork", () => {
  it("queries Overpass with a POST, a timeout and a generic User-Agent, and builds the network", async () => {
    const { fetch, d } = deps();
    const net = await loadBoxNetwork(box, d);
    expect(net.links).toHaveLength(12);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(OVERPASS_URL);
    expect(OVERPASS_URL).toBe("https://overpass-api.de/api/interpreter");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("user-agent")).toBe("RushHour4-hackathon");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const query = new URLSearchParams(String(init?.body)).get("data")!;
    expect(query).toContain("(1.3100,103.7600,1.3200,103.7700)");
    expect(query).toContain("[timeout:25]");
  });

  it("caches the raw JSON at a path rounded to 4 decimals", async () => {
    const { store, d } = deps();
    await loadBoxNetwork({ south: 1.310004, west: 103.759996, north: 1.32, east: 103.77 }, d);
    expect(cachePath(box)).toBe("boxes/osm/1.3100,103.7600,1.3200,103.7700.json");
    expect(store.get("boxes/osm/1.3100,103.7600,1.3200,103.7700.json")).toEqual(JSON.parse(fixtureText));
  });

  it("uses the cache for the same box with no second fetch", async () => {
    const { fetch, d } = deps();
    const first = await loadBoxNetwork(box, d);
    const second = await loadBoxNetwork({ ...box, south: 1.31001 }, d);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("rejects a box larger than 2 km x 2 km without fetching", async () => {
    const { fetch, d } = deps();
    // 0.02 degrees of latitude is about 2.2 km.
    await expect(loadBoxNetwork({ south: 1.30, west: 103.76, north: 1.32, east: 103.77 }, d)).rejects.toBeInstanceOf(BoxTooLargeError);
    await expect(loadBoxNetwork({ south: 1.31, west: 103.75, north: 1.32, east: 103.77 }, d)).rejects.toBeInstanceOf(BoxTooLargeError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an empty or inverted box", async () => {
    const { d } = deps();
    await expect(loadBoxNetwork({ ...box, north: box.south }, d)).rejects.toThrow(/box/i);
    await expect(loadBoxNetwork({ ...box, east: 103.75 }, d)).rejects.toThrow(/box/i);
  });

  it("fails on an Overpass error and caches nothing", async () => {
    const { storage, d } = deps(() => new Response("rate limited", { status: 429 }));
    await expect(loadBoxNetwork(box, d)).rejects.toThrow(/429/);
    expect(storage.writeJson).not.toHaveBeenCalled();
  });
});

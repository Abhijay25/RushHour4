import { describe, expect, it, vi } from "vitest";
import { buildApp, requestForLog, type Deps } from "../../src/server/app";
import { createFakePlaceSearch, createPlaceSearch, parseGivenPlace, titleCase, toPlaces, type PlaceSearch } from "../../src/server/places";

const oneMap = (results: object[]) => ({ found: results.length, totalNumPages: 1, pageNum: 1, results });
const clementiMrt = {
  SEARCHVAL: "CLEMENTI MRT STATION (EW23)",
  ADDRESS: "3155 COMMONWEALTH AVENUE WEST CLEMENTI MRT STATION SINGAPORE 129588",
  POSTAL: "129588",
  LATITUDE: "1.31514",
  LONGITUDE: "103.76525",
};

const okFetch = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

function app(places?: PlaceSearch) {
  const d: Deps = {
    storage: {
      createUploadUrl: vi.fn(),
      createReadUrl: vi.fn(),
      exists: vi.fn(async () => false),
      writeJson: vi.fn(),
      readJson: vi.fn(async () => null) as Deps["storage"]["readJson"],
      createJson: vi.fn(async () => true),
      list: vi.fn(async () => []),
      gsUri: (p: string) => `gs://bucket/${p}`,
    },
    gemini: { checkVideo: vi.fn() },
    sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
    places,
  };
  return buildApp(d);
}

describe("toPlaces (OneMap answer)", () => {
  it("turns OneMap's string coordinates into numbers, labelled with the address in title case, with the postal code", () => {
    expect(toPlaces(oneMap([clementiMrt]))).toEqual([
      { label: "3155 Commonwealth Avenue West Clementi MRT Station Singapore 129588", postal: "129588", lat: 1.31514, lng: 103.76525 },
    ]);
  });

  it("gives an empty postal code when OneMap has none", () => {
    expect(toPlaces(oneMap([{ ...clementiMrt, ADDRESS: "CLEMENTI AVENUE 3", POSTAL: "NIL" }]))[0].postal).toBe("");
  });

  it.each([
    ["CLEMENTI AVENUE 3 / COMMONWEALTH AVENUE WEST", "Clementi Avenue 3 / Commonwealth Avenue West"],
    ["BLK 431 CLEMENTI AVENUE 3", "Blk 431 Clementi Avenue 3"],
    ["JURONG EAST MRT STATION (EW24 / NS1)", "Jurong East MRT Station (EW24 / NS1)"],
    ["ST. ANDREW'S CATHEDRAL", "St. Andrew's Cathedral"],
  ])("title-cases %s", (raw, label) => {
    expect(titleCase(raw)).toBe(label);
  });

  it("keeps at most 5, drops repeats, results outside Singapore and results without coordinates", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...clementiMrt, ADDRESS: `BLK ${i}` }));
    const odd = [
      { ...clementiMrt, ADDRESS: "BLK 0" },
      { ...clementiMrt, ADDRESS: "FAR AWAY", LATITUDE: "40.7", LONGITUDE: "-74" },
      { ...clementiMrt, ADDRESS: "NO COORDS", LATITUDE: "NIL" },
    ];
    const places = toPlaces(oneMap([...odd, ...many]));
    expect(places.map((p) => p.label)).toEqual(["Blk 0", "Blk 1", "Blk 2", "Blk 3", "Blk 4"]);
  });

  it("throws when the answer has no results list", () => {
    expect(() => toPlaces({ error: "nope" })).toThrow();
  });
});

describe("createPlaceSearch", () => {
  it("asks OneMap with the query and caches the answer per query, ignoring case and spaces", async () => {
    const fetch = okFetch(oneMap([clementiMrt]));
    const search = createPlaceSearch({ fetch });
    const first = await search.search("Clementi MRT");
    const again = await search.search("  clementi mrt ");
    expect(again).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(url).toBe(
      "https://www.onemap.gov.sg/api/common/elastic/search?searchVal=Clementi%20MRT&returnGeom=Y&getAddrDetails=Y&pageNum=1",
    );
  });

  it("does not cache a failure, so the next search tries again", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(oneMap([clementiMrt])), { status: 200 }));
    const search = createPlaceSearch({ fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(search.search("Clementi")).rejects.toThrow();
    await expect(search.search("Clementi")).resolves.toHaveLength(1);
  });

  it("asks OpenStreetMap's Nominatim when OneMap refuses, and keeps only Singapore places", async () => {
    const nominatim = [
      {
        display_name: "Popular, 3155, Commonwealth Avenue West, Clementi Central, Clementi, West Region, Singapore, 129588, Singapore",
        lat: "1.3149923",
        lon: "103.7647564",
        address: { postcode: "129588" },
      },
      { display_name: "Somewhere, Johor Bahru, Malaysia", lat: "1.46", lon: "103.2", address: {} },
    ];
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("token needed", { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(nominatim), { status: 200 }));
    const search = createPlaceSearch({ fetch: fetch as unknown as typeof globalThis.fetch });
    expect(await search.search("clementi mall")).toEqual([
      { label: "Popular, 3155, Commonwealth Avenue West, Clementi Central, Singapore 129588", postal: "129588", lat: 1.3149923, lng: 103.7647564 },
    ]);
    expect(String(fetch.mock.calls[1][0])).toContain("nominatim.openstreetmap.org/search?q=clementi%20mall&countrycodes=sg");
  });

  it("gives up after the timeout", async () => {
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))),
    );
    const search = createPlaceSearch({ fetch: hang as unknown as typeof fetch, timeoutMs: 20 });
    await expect(search.search("Clementi")).rejects.toThrow();
  });
});

describe("GET /api/places", () => {
  it("returns up to 5 places as {label, postal, lat, lng}", async () => {
    const res = await app(createPlaceSearch({ fetch: okFetch(oneMap([clementiMrt])) })).inject({ method: "GET", url: "/api/places?q=clementi" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      places: [{ label: "3155 Commonwealth Avenue West Clementi MRT Station Singapore 129588", postal: "129588", lat: 1.31514, lng: 103.76525 }],
    });
  });

  it.each([["missing", ""], ["one character", "?q=a"], ["spaces only", "?q=%20%20%20%20"]])("returns 400 when the query is %s", async (_l, qs) => {
    const search = { search: vi.fn() };
    const res = await app(search).inject({ method: "GET", url: `/api/places${qs}` });
    expect(res.statusCode).toBe(400);
    expect(search.search).not.toHaveBeenCalled();
  });

  it("returns a retryable 502 when OneMap fails", async () => {
    const search = { search: vi.fn(async () => Promise.reject(new Error("timeout"))) };
    const res = await app(search).inject({ method: "GET", url: "/api/places?q=clementi" });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ retryable: true });
  });

  it("FAKE_CLOUD answers with Clementi places without the network", async () => {
    const res = await app(createFakePlaceSearch()).inject({ method: "GET", url: "/api/places?q=cl" });
    const places = res.json().places as { label: string; postal: string; lat: number; lng: number }[];
    expect(places.length).toBeGreaterThan(0);
    expect(places.every((p) => p.label.includes("Clementi") && typeof p.postal === "string" && p.lat > 1.3 && p.lng > 103.7)).toBe(true);
  });
});

describe("parseGivenPlace", () => {
  it("accepts text, trimmed and capped at 200 characters", () => {
    expect(parseGivenPlace("  Clementi Ave 3 ")).toEqual({ ok: true, place: { label: "Clementi Ave 3" } });
    expect(parseGivenPlace("x".repeat(300))).toMatchObject({ ok: true, place: { label: "x".repeat(200) } });
    expect(parseGivenPlace(undefined)).toEqual({ ok: true, place: { label: "" } });
  });

  it("accepts a picked place inside Singapore, with or without a postal code", () => {
    expect(parseGivenPlace({ label: "Clementi MRT", postal: "129588", lat: 1.315, lng: 103.765 })).toEqual({
      ok: true,
      place: { label: "Clementi MRT", postal: "129588", lat: 1.315, lng: 103.765 },
    });
    expect(parseGivenPlace({ label: "Clementi Ave 3", postal: "", lat: 1.315, lng: 103.765 })).toMatchObject({ ok: true, place: { postal: "" } });
    expect(parseGivenPlace({ label: "My location", lat: 1.315, lng: 103.765 })).toMatchObject({ ok: true, place: { postal: "" } });
  });

  it.each([
    ["north of Singapore", { label: "JB", lat: 1.49, lng: 103.76 }],
    ["west of Singapore", { label: "x", lat: 1.3, lng: 103.5 }],
    ["lat as text", { label: "x", lat: "1.3", lng: 103.76 }],
    ["no label", { lat: 1.3, lng: 103.76 }],
    ["a postal code that isn't 6 digits", { label: "x", postal: "12345", lat: 1.3, lng: 103.76 }],
    ["a postal code as a number", { label: "x", postal: 129588, lat: 1.3, lng: 103.76 }],
    ["a number", 42],
    ["a list", [1.3, 103.76]],
  ])("rejects %s", (_l, raw) => {
    expect(parseGivenPlace(raw).ok).toBe(false);
  });
});

describe("request logs", () => {
  it("leave out the query string, so typed places stay out of the logs", () => {
    expect(requestForLog({ method: "GET", url: "/api/places?q=blk%20431%20clementi" })).toEqual({ method: "GET", url: "/api/places" });
  });
});

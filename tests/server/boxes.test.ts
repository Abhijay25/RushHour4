import { describe, expect, it, vi } from "vitest";
import { buildApp, type Deps } from "../../src/server/app";
import { createFakeSuggester } from "../../src/server/fakeCloud";
import type { BoxDeps, SpeedSegment } from "../../src/server/boxes";
import { parseSuggestion, type RawSuggestion } from "../../src/server/suggest";
import { checkKey, diagnosisPath } from "../../src/server/checks";
import { saveReport } from "../../src/server/reports";
import type { AssignResult } from "../../src/sim/assign";
import type { Change } from "../../src/sim/changes";
import { rank, type Score } from "../../src/sim/scores";
import { validateChange } from "../../src/sim/changes";
import type { Network } from "../../src/sim/network";

// A box about 1 km x 1 km around Clementi.
const BBOX = [103.76, 1.31, 103.769, 1.319];

const SEGMENT = { lat1: 1.311, lng1: 103.761, lat2: 1.312, lng2: 103.762, speedKmh: 20 };

const network = (): Network => ({
  nodes: [
    { id: "A", lat: 1.311, lng: 103.761 },
    { id: "B", lat: 1.312, lng: 103.762, signalised: true },
    { id: "C", lat: 1.313, lng: 103.763 },
    { id: "D", lat: 1.314, lng: 103.764 },
  ],
  links: [
    { id: "ab", from: "A", to: "B", lengthM: 500, lanes: 2, freeSpeedKmh: 50, capacityPerLaneVph: 1000, name: "Commonwealth Ave West" },
    { id: "bc", from: "B", to: "C", lengthM: 400, lanes: 1, freeSpeedKmh: 40, capacityPerLaneVph: 1000, greenShare: 0.5, geometry: [[103.762, 1.312], [103.7625, 1.3125], [103.763, 1.313]] },
    { id: "bd", from: "B", to: "D", lengthM: 300, lanes: 1, freeSpeedKmh: 40, capacityPerLaneVph: 1000, name: "Clementi Ave 3" },
    { id: "cd", from: "C", to: "D", lengthM: 200, lanes: 1, freeSpeedKmh: 30, capacityPerLaneVph: 1000 },
  ],
  bannedTurns: [],
  entries: ["A"],
  exits: ["D"],
});

// Flows per link; with the capacities above: ab 0.95, bc 0.96, bd 0.92, cd 0.5.
const FLOWS: Record<string, number> = { ab: 1900, bc: 480, bd: 920, cd: 500 };

function fakeAssign(net: Network): AssignResult {
  const linkFlows: Record<string, number> = {};
  const linkTimesSec: Record<string, number> = {};
  const linkVc: Record<string, number> = {};
  let totalVehHours = 0;
  for (const l of net.links) {
    linkFlows[l.id] = FLOWS[l.id] ?? 0;
    linkVc[l.id] = linkFlows[l.id] / (l.lanes * l.capacityPerLaneVph * (l.greenShare ?? 1));
    linkTimesSec[l.id] = (l.lengthM / (l.freeSpeedKmh / 3.6)) * 2;
    totalVehHours += (FLOWS[l.id] ?? 0) / l.lanes / 10;
  }
  return { linkFlows, linkTimesSec, linkVc, odTimesSec: [], odPaths: [], unroutable: [], totalVehHours, gap: 0, iterations: 1 };
}

const fakeScore = (baseline: AssignResult, after: AssignResult, net: Network): Score => ({
  totalVehHoursChangePct: ((after.totalVehHours - baseline.totalVehHours) / baseline.totalVehHours) * 100,
  topOdChanges: [],
  worstOd: null,
  newHotspots: after.linkFlows.cd !== baseline.linkFlows.cd ? ["cd"] : [],
  // Closing cd cuts C off from D in this fake.
  lostOds: net.links.some((l) => l.id === "cd") ? [] : [{ from: "C", to: "D", vph: 100 }],
});

function boxDeps(overrides: Partial<BoxDeps> = {}): BoxDeps {
  return {
    suggester: {
      suggest: vi.fn(async (): Promise<RawSuggestion> => ({
        diagnosis: "Right turners from Commonwealth Ave West block the junction.",
        changes: [
          { title: "Extra lane on Commonwealth", why: "More room to queue", change: { type: "add_lane", link: "ab", count: 1 } },
          { title: "Slip road", why: "Bypass", change: { type: "split_road", from: "A", to: "nowhere", lanes: 1 } },
          { title: "Extra lane on Clementi Ave 3", why: "Clears the right turn", change: { type: "add_lane", link: "bd", count: 1 } },
        ],
        notTested: [{ title: "Shelter", why: "No shade at the stop" }],
        dropped: [],
      })),
      refine: vi.fn(async () => []),
    },
    loadBoxNetwork: vi.fn(async () => network()),
    speedsFromSegments: vi.fn((_net: Network, segments: SpeedSegment[]): Record<string, number> => (segments.some((g) => g.lat1 === 1.311) ? { ab: 20 } : {})),
    estimateDemand: vi.fn(async () => [{ from: "A", to: "D", vph: 2000 }]),
    calibrate: vi.fn(async (_net, demand) => ({ demand, matchPct: 87 })),
    assign: vi.fn(fakeAssign),
    validateChange: vi.fn((net: Network, change: unknown) => {
      const c = change as Record<string, unknown>;
      if (c.type === "split_road") {
        return net.nodes.some((n) => n.id === c.to) ? { ok: true as const } : { ok: false as const, reason: `Unknown node: ${String(c.to)}.` };
      }
      if (c.type !== "add_lane" && c.type !== "close_road") return { ok: false as const, reason: `Unknown change type: ${String(c.type)}.` };
      return net.links.some((l) => l.id === c.link) ? { ok: true as const } : { ok: false as const, reason: `Unknown link: ${String(c.link)}.` };
    }),
    applyChange: vi.fn((net: Network, change: Change) => {
      if (change.type === "add_lane") {
        return { ...net, links: net.links.map((l) => (l.id === change.link ? { ...l, lanes: l.lanes + 1 } : l)) };
      }
      if (change.type === "close_road") return { ...net, links: net.links.filter((l) => l.id !== change.link) };
      return net;
    }),
    score: vi.fn(fakeScore),
    rank: vi.fn(rank) as unknown as BoxDeps["rank"],
    selectLink: vi.fn((_net, _demand, _result, linkId: string) =>
      linkId === "bc"
        ? [{ from: "A", to: "D", vph: 300, share: 0.6 }, { from: "A", to: "C", vph: 100, share: 0.3 }, { from: "B", to: "D", vph: 20, share: 0.1 }]
        : [{ from: "A", to: "D", vph: 100, share: 1 }],
    ),
    now: () => new Date("2026-12-05T10:15:00Z"), // 18:15 in Singapore
    ...overrides,
  };
}

function memoryStorage(): Deps["storage"] & { files: Map<string, unknown> } {
  const files = new Map<string, unknown>();
  return {
    files,
    createUploadUrl: vi.fn(async () => "https://upload"),
    createReadUrl: vi.fn(async () => "https://read"),
    exists: vi.fn(async (p: string) => files.has(p)),
    writeJson: vi.fn(async (p: string, data: unknown) => {
      files.set(p, JSON.parse(JSON.stringify(data)));
    }),
    readJson: vi.fn(async (p: string) => (files.has(p) ? structuredClone(files.get(p)) : null)) as Deps["storage"]["readJson"],
    createJson: vi.fn(async (p: string, d: unknown) => (files.has(p) ? false : (files.set(p, structuredClone(d)), true))),
    list: vi.fn(async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix))),
    gsUri: (p: string) => `gs://bucket/${p}`,
  };
}

function setup(overrides: Partial<BoxDeps> = {}) {
  const storage = memoryStorage();
  const boxes = boxDeps(overrides);
  const app = buildApp({
    storage,
    gemini: { checkVideo: vi.fn() },
    sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
    boxes,
  });
  return { app, storage, boxes };
}

async function createBox(app: ReturnType<typeof setup>["app"], body: object = { bbox: BBOX }) {
  const res = await app.inject({ method: "POST", url: "/api/boxes", payload: body });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe("POST /api/boxes", () => {
  it.each([
    ["missing bbox", {}],
    ["three numbers", { bbox: [1, 2, 3] }],
    ["strings", { bbox: ["103.76", "1.31", "103.77", "1.32"] }],
    ["min above max", { bbox: [103.769, 1.31, 103.76, 1.319] }],
    ["zero size", { bbox: [103.76, 1.31, 103.76, 1.319] }],
    ["out of range", { bbox: [103.76, 91, 103.77, 92] }],
    ["wider than 2 km", { bbox: [103.76, 1.31, 103.79, 1.319] }],
    ["taller than 2 km", { bbox: [103.76, 1.31, 103.769, 1.34] }],
    ["hour 24", { bbox: BBOX, hour: 24 }],
    ["fractional hour", { bbox: BBOX, hour: 7.5 }],
    ["upload ids not strings", { bbox: BBOX, uploadIds: [1] }],
    ["upload id not an id", { bbox: BBOX, uploadIds: ["../secret"] }],
    ["speed segments not a list", { bbox: BBOX, speedSegments: "fast" }],
    ["speed segment missing a field", { bbox: BBOX, speedSegments: [{ lat1: 1.31, lng1: 103.76, lat2: 1.312, speedKmh: 20 }] }],
  ])("returns 400 for %s", async (_label, body) => {
    const { app, boxes } = setup();
    const res = await app.inject({ method: "POST", url: "/api/boxes", payload: body });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toEqual(expect.any(String));
    expect(boxes.loadBoxNetwork).not.toHaveBeenCalled();
  });

  it("accepts a box just under 2 km x 2 km", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "POST", url: "/api/boxes", payload: { bbox: [103.76, 1.31, 103.7779, 1.3279] } });
    expect(res.statusCode).toBe(200);
  });

  it("returns the roads, calibration, jams and total in exactly the agreed shape", async () => {
    const { app } = setup();
    const body = await createBox(app);
    expect(Object.keys(body).sort()).toEqual(["boxId", "calibration", "jams", "roads", "totalVehHours", "uploadIds"]);
    expect(body.boxId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.calibration).toEqual({ matchPct: 87, usedLtaSpeeds: false });
    expect(body.totalVehHours).toBeCloseTo(190 / 2 + 48 + 92 + 50);

    expect(body.roads.type).toBe("FeatureCollection");
    expect(body.roads.features).toHaveLength(4);
    const ab = body.roads.features[0];
    expect(ab).toEqual({
      type: "Feature",
      geometry: { type: "LineString", coordinates: [[103.761, 1.311], [103.762, 1.312]] },
      properties: { linkId: "ab", name: "Commonwealth Ave West", vc: 0.95, speedKmh: 25, lanes: 2 },
    });
    const bc = body.roads.features[1];
    expect(bc.geometry.coordinates).toEqual([[103.762, 1.312], [103.7625, 1.3125], [103.763, 1.313]]);
    expect(bc.properties).toEqual({ linkId: "bc", name: null, vc: 0.96, speedKmh: 20, lanes: 1 });
  });

  it("lists jammed links (v/c at least 0.9) by vehicle-hours of delay, with where each goes", async () => {
    // Delay = flow x (time - free-flow time); the fake doubles free-flow time. ab 1900 x 36 s = 19.0 h,
    // bd 920 x 27 s = 6.9 h, bc 480 x 36 s = 4.8 h, though bc is the fullest (96%).
    const { app, boxes } = setup();
    const body = await createBox(app);
    expect(body.jams.map((j: { linkId: string }) => j.linkId)).toEqual(["ab", "bd", "bc"]);
    expect(body.jams.find((j: { linkId: string }) => j.linkId === "bc")).toEqual({
      linkId: "bc",
      name: null,
      vc: 0.96,
      goesTo: [{ to: "D", share: 0.7 }, { to: "C", share: 0.3 }],
    });
    expect(boxes.selectLink).toHaveBeenCalledTimes(3);
  });

  const allJammed = () => vi.fn((net: Network) => {
    const r = fakeAssign(net);
    for (const id of Object.keys(r.linkVc)) r.linkVc[id] = 2;
    return r;
  });

  it("lists every jam with where its traffic goes, up to 5", async () => {
    const { app, boxes } = setup({ assign: allJammed() });
    const body = await createBox(app);
    expect(body.jams).toHaveLength(4);
    for (const j of body.jams) expect(j.goesTo.length, j.linkId).toBeGreaterThan(0);
    expect(boxes.selectLink).toHaveBeenCalledTimes(4);
  });

  it("lists the 5 jams with the most delay out of 6", async () => {
    // Six 1000 m links at 36 km/h (100 s free flow); the fake doubles that, so delay is flow x 100 s.
    const flows = [300, 900, 600, 1200, 150, 450];
    const ids = flows.map((_, i) => `j${i}`);
    const net: Network = {
      nodes: ids.flatMap((id) => [{ id: `${id}a`, lat: 1.311, lng: 103.761 }, { id: `${id}b`, lat: 1.312, lng: 103.762 }]),
      links: ids.map((id, i) => ({ id, from: `${id}a`, to: `${id}b`, lengthM: 1000, lanes: 1, freeSpeedKmh: 36, capacityPerLaneVph: 100, name: `Road ${i}` })),
      bannedTurns: [], entries: [], exits: [],
    };
    const assign = vi.fn((n: Network) => {
      const r = fakeAssign(n);
      n.links.forEach((l, i) => {
        r.linkFlows[l.id] = flows[i];
        r.linkVc[l.id] = 2;
      });
      return r;
    });
    const { app } = setup({ loadBoxNetwork: vi.fn(async () => net), assign });
    const body = await createBox(app);
    expect(body.jams.map((j: { linkId: string }) => j.linkId)).toEqual(["j3", "j1", "j2", "j5", "j0"]);
  });

  it("keeps the segment with more delay when one road shows twice at the same fullness", async () => {
    // bd and cd both "Clementi Ave 3" at 200%; bd has 920 x 27 s of delay, cd 500 x 24 s.
    const net = network();
    net.links.find((l) => l.id === "cd")!.name = "Clementi Ave 3";
    const { app } = setup({ assign: allJammed(), loadBoxNetwork: vi.fn(async () => net) });
    const body = await createBox(app);
    const same = body.jams.filter((j: { name: string | null }) => j.name === "Clementi Ave 3");
    expect(same.map((j: { linkId: string }) => j.linkId)).toEqual(["bd"]);
  });

  it("leaves out a jam no trip pair uses", async () => {
    const { app } = setup({
      assign: allJammed(),
      selectLink: vi.fn((_net, _demand, _result, linkId: string) => (linkId === "bd" ? [] : [{ from: "A", to: "D", vph: 100, share: 1 }])),
    });
    const body = await createBox(app);
    expect(body.jams.map((j: { linkId: string }) => j.linkId).sort()).toEqual(["ab", "bc", "cd"]);
  });

  it("shows a road split into several links once, by name and fullness", async () => {
    const net = network();
    net.links.find((l) => l.id === "cd")!.name = "Clementi Ave 3";
    const { app } = setup({ assign: allJammed(), loadBoxNetwork: vi.fn(async () => net) });
    const body = await createBox(app);
    expect(body.jams.filter((j: { name: string | null }) => j.name === "Clementi Ave 3")).toHaveLength(1);
    expect(body.jams.filter((j: { name: string | null }) => j.name === null)).toHaveLength(1);
  });

  it("names an unnamed road from its type in the jams and on the map", async () => {
    const net = network();
    net.links.find((l) => l.id === "bc")!.roadType = "residential";
    const { app } = setup({ loadBoxNetwork: vi.fn(async () => net) });
    const body = await createBox(app);
    expect(body.jams.find((j: { linkId: string }) => j.linkId === "bc")).toMatchObject({ name: "Unnamed residential road" });
    expect(body.roads.features[1].properties.name).toBe("Unnamed residential road");
  });

  it("defaults the hour to the current Singapore hour and passes speeds, uploads and hour on", async () => {
    const { app, boxes, storage } = setup();
    const uploadId = "11111111-2222-3333-4444-555555555555";
    storage.files.set(`uploads/${uploadId}/check.json`, {
      check: { ok: true, junctionType: "4-way signalised", trafficVisible: true, cameraStable: true, problems: [] },
      note: "Jams after 6pm",
      place: "Clementi",
    });
    const body = await createBox(app, { bbox: BBOX, uploadIds: [uploadId], speedSegments: [SEGMENT] });
    expect(boxes.estimateDemand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ hour: 18, speeds: { ab: 20 }, uploads: [expect.objectContaining({ uploadId, note: "Jams after 6pm" })] }),
    );
    expect(boxes.speedsFromSegments).toHaveBeenCalledWith(expect.anything(), [SEGMENT]);
    expect(body.calibration).toEqual({ matchPct: 87, usedLtaSpeeds: true });
  });

  it("with no uploadIds, uses the diagnosed reports inside the box, passes their turn counts on and says which it used", async () => {
    const { app, boxes, storage } = setup();
    const inside = "11111111-2222-3333-4444-555555555555";
    const outside = "21111111-2222-3333-4444-555555555555";
    const turnCounts = [{ approach: "From the bottom of the frame", left: 9, straight: 46, right: 23, perMinutes: 3 }];
    for (const [id, lat, lng] of [[inside, 1.314, 103.764], [outside, 1.35, 103.9]] as const) {
      const c = { check: { ok: true, junctionType: "4-way", problems: [] }, startSec: 0, endSec: 60, note: "", place: "Clementi", lat, lng };
      storage.files.set(`uploads/${id}/check.json`, c);
      const diagnosis = { summary: "Short pocket", causes: [], turnCounts, signal: null, confidence: "medium" as const };
      storage.files.set(diagnosisPath(id, checkKey(c)), diagnosis);
      await saveReport(storage, id, checkKey(c), c, diagnosis);
    }
    const body = await createBox(app);
    expect(body.uploadIds).toEqual([inside]);
    expect(boxes.estimateDemand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ uploads: [expect.objectContaining({ uploadId: inside, place: "Clementi", turnCounts })] }),
    );
  });

  it("uses only the uploadIds given, even when reports are in the box, and an empty list means none", async () => {
    const { app, storage } = setup();
    const id = "11111111-2222-3333-4444-555555555555";
    const c = { check: { ok: true, junctionType: "4-way", problems: [] }, startSec: 0, endSec: 60, place: "Clementi", lat: 1.314, lng: 103.764 };
    storage.files.set(`uploads/${id}/check.json`, c);
    const diagnosis = { summary: "x", causes: [], turnCounts: [], signal: null, confidence: "low" as const };
    storage.files.set(diagnosisPath(id, checkKey(c)), diagnosis);
    await saveReport(storage, id, checkKey(c), c, diagnosis);
    expect((await createBox(app, { bbox: BBOX, uploadIds: [] })).uploadIds).toEqual([]);
  });

  it("skips a found report whose upload is rechecked somewhere else before the box loads it", async () => {
    const { app, boxes, storage } = setup();
    const id = "11111111-2222-3333-4444-555555555555";
    const inside = { check: { ok: true, junctionType: "4-way", problems: [] }, startSec: 0, endSec: 60, place: "Clementi", lat: 1.314, lng: 103.764 };
    const outside = { ...inside, place: "Tampines", lat: 1.35, lng: 103.94 };
    const counts = (n: number) => [{ approach: "x", left: n, straight: n, right: n, perMinutes: 1 }];
    for (const [c, n] of [[inside, 1], [outside, 99]] as const) {
      storage.files.set(diagnosisPath(id, checkKey(c)), { summary: "s", causes: [], turnCounts: counts(n), signal: null, confidence: "low" });
    }
    storage.files.set(`uploads/${id}/check.json`, inside);
    await saveReport(storage, id, checkKey(inside), inside, { summary: "s", causes: [], turnCounts: counts(1), signal: null, confidence: "low" });
    // The recheck lands after the reports were found and before the box reads the check.
    const read = storage.readJson;
    let checkReads = 0;
    storage.readJson = vi.fn(async (p: string) => {
      if (p === `uploads/${id}/check.json` && ++checkReads === 2) storage.files.set(p, outside);
      return read(p);
    }) as typeof storage.readJson;

    const body = await createBox(app);
    expect(body.uploadIds).toEqual([]);
    expect(boxes.estimateDemand).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ uploads: [] }));
  });

  it("auto-selection tests the box with exact coordinates, not the rounded ones planners see", async () => {
    const { app, storage } = setup();
    const id = "11111111-2222-3333-4444-555555555555";
    // 1.31904 rounds to 1.319, the box's north edge, but is outside it.
    const c = { check: { ok: true, junctionType: "4-way", problems: [] }, startSec: 0, endSec: 60, place: "Clementi", lat: 1.31904, lng: 103.764 };
    storage.files.set(`uploads/${id}/check.json`, c);
    const diagnosis = { summary: "x", causes: [], turnCounts: [], signal: null, confidence: "low" as const };
    storage.files.set(diagnosisPath(id, checkKey(c)), diagnosis);
    await saveReport(storage, id, checkKey(c), c, diagnosis);
    expect((await createBox(app)).uploadIds).toEqual([]);
  });

  it("leaves out uploadIds that have no check", async () => {
    const { app } = setup();
    const body = await createBox(app, { bbox: BBOX, uploadIds: ["11111111-2222-3333-4444-555555555555"] });
    expect(body.uploadIds).toEqual([]);
  });

  it("returns a retryable 502 when the reports can't be read", async () => {
    const { app, storage } = setup();
    storage.list = vi.fn(async () => Promise.reject(new Error("gcs down")));
    const res = await app.inject({ method: "POST", url: "/api/boxes", payload: { bbox: BBOX } });
    expect(res.statusCode).toBe(502);
  });

  it("uses the hour given", async () => {
    const { app, boxes } = setup();
    await createBox(app, { bbox: BBOX, hour: 8 });
    expect(boxes.estimateDemand).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ hour: 8 }));
  });

  it("says LTA speeds were not used when none were sent", async () => {
    const { app, boxes } = setup();
    const body = await createBox(app);
    expect(body.calibration.usedLtaSpeeds).toBe(false);
    expect(boxes.speedsFromSegments).not.toHaveBeenCalled();
    expect(boxes.estimateDemand).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ speeds: null }));
  });

  it("says LTA speeds were not used when no segment matched a link", async () => {
    const { app, boxes } = setup();
    const body = await createBox(app, { bbox: BBOX, speedSegments: [{ ...SEGMENT, lat1: 1.2 }] });
    expect(body.calibration.usedLtaSpeeds).toBe(false);
    expect(boxes.estimateDemand).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ speeds: null }));
  });

  it("takes the LTA map's road features as they are and uses their speeds", async () => {
    const { app, boxes } = setup();
    const ltaRoads = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "LineString", coordinates: [[SEGMENT.lng1, SEGMENT.lat1], [SEGMENT.lng2, SEGMENT.lat2]] },
          properties: { road_name: "CLEMENTI AVENUE 3", avg_speed_kmh: 20 },
        },
      ],
    };
    const body = await createBox(app, { bbox: BBOX, ltaRoads });
    expect(boxes.speedsFromSegments).toHaveBeenCalledWith(expect.anything(), [SEGMENT]);
    expect(body.calibration.usedLtaSpeeds).toBe(true);
  });

  it("rejects ltaRoads that are not road features with 400", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "POST", url: "/api/boxes", payload: { bbox: BBOX, ltaRoads: "roads" } });
    expect(res.statusCode).toBe(400);
  });

  it("saves the box to storage", async () => {
    const { app, storage } = setup();
    const body = await createBox(app);
    expect(storage.files.has(`boxes/${body.boxId}.json`)).toBe(true);
  });

  it("returns a retryable 502 when the roads cannot be loaded", async () => {
    const { app } = setup({ loadBoxNetwork: vi.fn(async () => { throw new Error("Overpass 429"); }) });
    const res = await app.inject({ method: "POST", url: "/api/boxes", payload: { bbox: BBOX } });
    expect(res.statusCode).toBe(502);
    expect(res.json().retryable).toBe(true);
  });
});

describe("POST /api/boxes/:id/suggest", () => {
  it("returns the diagnosis, valid changes with ids, notTested, and invalid changes in dropped", async () => {
    const { app } = setup();
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["changes", "diagnosis", "dropped", "notTested", "suggestionId"]);
    expect(body.suggestionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.diagnosis).toMatch(/Right turners/);
    expect(body.changes).toEqual([
      { id: "c1", title: "Extra lane on Commonwealth", why: "More room to queue", change: { type: "add_lane", link: "ab", count: 1 } },
      { id: "c2", title: "Extra lane on Clementi Ave 3", why: "Clears the right turn", change: { type: "add_lane", link: "bd", count: 1 } },
    ]);
    expect(body.notTested).toEqual([{ title: "Shelter", why: "No shade at the stop" }]);
    expect(body.dropped).toEqual([{ title: "Slip road", reason: "Unknown node: nowhere." }]);
  });

  it("gives Gemini the jams, where they go, nearby nodes and links, uploads and resident notes", async () => {
    const { app, boxes } = setup();
    const { boxId } = await createBox(app);
    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: { residentNotes: ["Too hot at the crossing"] } });
    const summary = vi.mocked(boxes.suggester.suggest).mock.calls[0][0];
    expect(summary.jams.find((j: { linkId: string }) => j.linkId === "bc")).toEqual({ linkId: "bc", name: null, vc: 0.96, goesTo: [{ to: "D", share: 0.7 }, { to: "C", share: 0.3 }] });
    expect(summary.nodes).toContainEqual({ id: "B", signalised: true });
    expect(summary.links).toContainEqual({ id: "ab", from: "A", to: "B", name: "Commonwealth Ave West", lanes: 2, vc: 0.95 });
    expect(summary.residentNotes).toEqual(["Too hot at the crossing"]);
  });

  it("returns 400 when resident notes are not a list of strings", async () => {
    const { app } = setup();
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: { residentNotes: "hot" } });
    expect(res.statusCode).toBe(400);
  });

  it("returns a retryable 502 when Gemini's answer is malformed", async () => {
    const { app } = setup({
      suggester: { suggest: vi.fn(async () => { throw new Error("Gemini returned malformed JSON"); }), refine: vi.fn() },
    });
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ message: expect.any(String), retryable: true });
  });

  it("returns 404 for an unknown box", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "POST", url: "/api/boxes/11111111-2222-3333-4444-555555555555/suggest", payload: {} });
    expect(res.statusCode).toBe(404);
    const bad = await app.inject({ method: "POST", url: "/api/boxes/..%2Fx/suggest", payload: {} });
    expect(bad.statusCode).toBe(404);
  });
  it("drops a lane closure with lanes: null instead of closing the whole road", async () => {
    const { app } = setup({
      validateChange,
      suggester: {
        // Through the real parser, as Gemini's JSON would arrive.
        suggest: vi.fn(async () =>
          parseSuggestion(
            JSON.stringify({ diagnosis: "d", changes: [{ title: "Close a lane", why: "w", change: { type: "close_road", link: "ab", lanes: null } }] }),
          )!,
        ),
        refine: vi.fn(),
      },
    });
    const { boxId } = await createBox(app);
    const body = (await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} })).json();
    expect(body.changes).toEqual([]);
    expect(body.dropped).toEqual([{ title: "Close a lane", reason: expect.stringContaining("lanes must be 1") }]);
  });

  it("keeps resident text echoed in a rejected suggestion out of the logs", async () => {
    const note = "Mrs Tan at block 312 says it floods";
    const { app } = setup({
      suggester: {
        suggest: vi.fn(async (): Promise<RawSuggestion> => ({
          diagnosis: "d",
          changes: [{ title: `Help ${note}`, why: "w", change: { type: "add_lane", link: note } }],
          notTested: [],
          dropped: [{ title: note, reason: "The suggestion had no title." }],
        })),
        refine: vi.fn(),
      },
    });
    const lines: string[] = [];
    const record = (...args: unknown[]) => void lines.push(JSON.stringify(args));
    const logger = { info: record, error: record, warn: record, debug: record, trace: record, fatal: record };
    app.addHook("onRequest", async (req) => {
      req.log = { ...req.log, ...logger } as typeof req.log;
    });
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    expect(res.json().dropped).toHaveLength(2);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain("Mrs Tan");
  });

  it("with the FAKE_CLOUD suggester, gives 2 valid changes on the box's roads, 1 dropped and 1 not tested", async () => {
    const { app } = setup({ suggester: createFakeSuggester() });
    const { boxId } = await createBox(app);
    const body = (await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} })).json();
    expect(body.changes.map((c: { change: Change }) => c.change)).toEqual([
      { type: "add_lane", link: "ab", count: 1 },
      { type: "close_road", link: "bd" },
    ]);
    expect(body.dropped).toHaveLength(1);
    expect(body.notTested).toHaveLength(1);
  });
});

describe("POST /api/boxes/:id/test", () => {
  it("returns the score, the roads with the new v/c, and new hotspots", async () => {
    const { app } = setup();
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test`, payload: { change: { type: "add_lane", link: "ab", count: 1 } } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["newHotspots", "roads", "score"]);
    expect(body.score.totalVehHoursChangePct).toBeCloseTo(((190 / 3 - 190 / 2) / (190 / 2 + 190)) * 100);
    expect(body.roads.features[0].properties).toEqual({ linkId: "ab", name: "Commonwealth Ave West", vc: 0.63, speedKmh: 25, lanes: 3 });
    expect(body.newHotspots).toEqual([]);
  });

  it("returns 400 with the reason for an invalid change", async () => {
    const { app, boxes } = setup();
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test`, payload: { change: { type: "add_lane", link: "zz" } } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ message: "Unknown link: zz." });
    expect(boxes.applyChange).not.toHaveBeenCalled();
  });

  it("returns 400 when the change is missing", async () => {
    const { app } = setup();
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test`, payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("caches by change: the same change again, with keys in another order, does not run the model", async () => {
    const { app, boxes } = setup();
    const { boxId } = await createBox(app);
    const first = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test`, payload: { change: { type: "add_lane", link: "ab", count: 1 } } });
    const assignCalls = vi.mocked(boxes.assign).mock.calls.length;
    const second = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test`, payload: { change: { count: 1, link: "ab", type: "add_lane" } } });
    expect(second.json()).toEqual(first.json());
    expect(vi.mocked(boxes.assign).mock.calls.length).toBe(assignCalls);

    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test`, payload: { change: { type: "add_lane", link: "bd", count: 1 } } });
    expect(vi.mocked(boxes.assign).mock.calls.length).toBe(assignCalls + 1);
  });

  it("returns 404 for an unknown box", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "POST",
      url: "/api/boxes/11111111-2222-3333-4444-555555555555/test",
      payload: { change: { type: "add_lane", link: "ab" } },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /api/boxes/:id/test-all", () => {
  it("returns 409 before suggestions exist", async () => {
    const { app } = setup();
    const { boxId } = await createBox(app);
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: {} });
    expect(res.statusCode).toBe(409);
  });

  it("tests the suggestion set it is given, even after a newer one", async () => {
    const { app, boxes } = setup();
    vi.mocked(boxes.suggester.suggest)
      .mockResolvedValueOnce({ diagnosis: "first", changes: [{ title: "First", why: "w", change: { type: "add_lane", link: "ab", count: 1 } }], notTested: [], dropped: [] })
      .mockResolvedValueOnce({ diagnosis: "second", changes: [{ title: "Second", why: "w", change: { type: "add_lane", link: "bd", count: 1 } }], notTested: [], dropped: [] });
    const { boxId } = await createBox(app);
    const [first, second] = await Promise.all([
      app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} }).then((r) => r.json()),
      app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} }).then((r) => r.json()),
    ]);
    expect(first.suggestionId).not.toBe(second.suggestionId);
    const testAll = async (suggestionId: string) =>
      (await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: { suggestionId } })).json();
    expect((await testAll(first.suggestionId)).results.map((r: { title: string }) => r.title)).toEqual(["First"]);
    expect((await testAll(second.suggestionId)).results.map((r: { title: string }) => r.title)).toEqual(["Second"]);
  });

  it("returns 404 for an unknown suggestion set and 400 for a malformed id", async () => {
    const { app } = setup();
    const { boxId } = await createBox(app);
    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    const unknown = await app.inject({
      method: "POST",
      url: `/api/boxes/${boxId}/test-all`,
      payload: { suggestionId: "11111111-2222-3333-4444-555555555555" },
    });
    expect(unknown.statusCode).toBe(404);
    const bad = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: { suggestionId: "../x" } });
    expect(bad.statusCode).toBe(400);
  });

  it("tests every suggested change and returns them ranked", async () => {
    const { app, boxes } = setup();
    const { boxId } = await createBox(app);
    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: {} });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // A second lane on bd halves its time, a bigger saving than a third lane on ab.
    expect(body.results.map((r: { id: string }) => r.id)).toEqual(["c2", "c1"]);
    expect(body.results[1]).toEqual({
      id: "c1",
      title: "Extra lane on Commonwealth",
      why: "More room to queue",
      change: { type: "add_lane", link: "ab", count: 1 },
      score: expect.objectContaining({ totalVehHoursChangePct: expect.any(Number) }),
      roads: expect.objectContaining({ type: "FeatureCollection" }),
      newHotspots: [],
    });
    expect(body.rounds).toBe(0);
    expect(boxes.rank).toHaveBeenCalled();
    expect(boxes.suggester.refine).not.toHaveBeenCalled();
  });

  it("with refine, tests up to 2 refined changes per round and stops after 2 rounds", async () => {
    let n = 0;
    const refine = vi.fn(async () => {
      n += 1;
      return [
        { title: `Refined ${n}a`, why: "w", change: { type: "close_road", link: "cd" } as unknown },
        { title: `Refined ${n}b`, why: "w", change: { type: "add_lane", link: "zz" } as unknown },
        { title: `Refined ${n}c`, why: "w", change: { type: "add_lane", link: "cd" } as unknown },
      ];
    });
    const { app, boxes } = setup();
    boxes.suggester.refine = refine;
    const { boxId } = await createBox(app);
    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: { refine: true } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(refine).toHaveBeenCalledTimes(2);
    // Round 2 sees that the closure cut off a trip pair.
    const round2 = (refine.mock.calls[1] as unknown[])[1] as { id: string; lostTrips: number }[];
    expect(round2.find((r) => r.id === "r1-1")?.lostTrips).toBe(1);
    expect(round2.find((r) => r.id === "c1")?.lostTrips).toBe(0);
    expect(body.rounds).toBe(2);
    // Round 2's close_road duplicates round 1's, so it is not tested twice.
    expect(body.results.map((r: { title: string }) => r.title).sort()).toEqual(
      ["Extra lane on Clementi Ave 3", "Extra lane on Commonwealth", "Refined 1a"].sort(),
    );
    expect(body.results.find((r: { title: string }) => r.title === "Refined 1a").id).toBe("r1-1");
    expect(body.dropped).toEqual([
      { title: "Refined 1b", reason: "Unknown link: zz." },
      { title: "Refined 2a", reason: "Already tested." },
      { title: "Refined 2b", reason: "Unknown link: zz." },
    ]);
  });

  it("stops refining when Gemini proposes nothing", async () => {
    const { app, boxes } = setup();
    const { boxId } = await createBox(app);
    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: { refine: true } });
    expect(boxes.suggester.refine).toHaveBeenCalledTimes(1);
    expect(res.json().rounds).toBe(1);
  });

  it("keeps the ranked results when a refine round fails", async () => {
    const { app, boxes } = setup();
    boxes.suggester.refine = vi.fn(async () => { throw new Error("Gemini down"); });
    const { boxId } = await createBox(app);
    await app.inject({ method: "POST", url: `/api/boxes/${boxId}/suggest`, payload: {} });
    const res = await app.inject({ method: "POST", url: `/api/boxes/${boxId}/test-all`, payload: { refine: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json().results).toHaveLength(2);
  });
});

import { describe, expect, it, vi } from "vitest";
import { buildApp, type Deps } from "../../src/server/app";
import { checkKey, diagnosisPath } from "../../src/server/checks";
import { findReports, parseBbox, reportPath, saveReport } from "../../src/server/reports";
import type { Diagnosis } from "../../src/shared/types";

const A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const B = "1f8fad5b-d9cb-469f-a165-70867728950e";
const C = "2f8fad5b-d9cb-469f-a165-70867728950e";

// Clementi, about 1 km a side.
const CLEMENTI = [103.76, 1.31, 103.769, 1.319] as [number, number, number, number];

const check = (lat?: number, lng?: number) => ({
  check: { ok: true, junctionType: "4-way signalised", trafficVisible: true, cameraStable: true, problems: [] },
  startSec: 30,
  endSec: 210,
  note: "",
  place: "Clementi Ave 3",
  ...(lat !== undefined ? { lat, lng } : {}),
});

const diagnosis = (summary: string): Diagnosis => ({
  summary,
  causes: [],
  turnCounts: [{ approach: "From the bottom of the frame", left: 9, straight: 46, right: 23, perMinutes: 3 }],
  signal: null,
  confidence: "medium",
});

function memory() {
  const files = new Map<string, unknown>();
  const storage: Deps["storage"] = {
    createUploadUrl: vi.fn(),
    createReadUrl: vi.fn(),
    exists: vi.fn(async (p: string) => files.has(p)),
    writeJson: vi.fn(async (p: string, d: unknown) => void files.set(p, structuredClone(d))),
    readJson: vi.fn(async (p: string) => (files.has(p) ? structuredClone(files.get(p)) : null)) as Deps["storage"]["readJson"],
    createJson: vi.fn(async (p: string, d: unknown) => (files.has(p) ? false : (files.set(p, structuredClone(d)), true))),
    list: vi.fn(async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix))),
    gsUri: (p: string) => `gs://bucket/${p}`,
  };
  return { files, storage };
}

/** An upload checked at lat/lng and diagnosed, with its report saved at the given time. */
async function diagnosed(m: ReturnType<typeof memory>, id: string, lat: number, lng: number, at: string, summary = "Short right-turn pocket") {
  const c = check(lat, lng);
  m.files.set(`uploads/${id}/check.json`, c);
  m.files.set(diagnosisPath(id, checkKey(c)), diagnosis(summary));
  await saveReport(m.storage, id, checkKey(c), c, diagnosis(summary), new Date(at));
}

describe("parseBbox", () => {
  it("reads west,south,east,north", () => {
    expect(parseBbox("103.76,1.31,103.769,1.319")).toEqual(CLEMENTI);
  });

  it.each([undefined, "", "1,2,3", "a,b,c,d", "103.77,1.31,103.76,1.319", "103.76,1.32,103.769,1.319", "1,,2,3", ["1", "2", "3", "4"]])(
    "rejects %j",
    (raw) => expect(parseBbox(raw)).toBeNull(),
  );
});

describe("saveReport", () => {
  it("saves nothing for a check without a location", async () => {
    const m = memory();
    const c = check();
    m.files.set(`uploads/${A}/check.json`, c);
    await saveReport(m.storage, A, checkKey(c), c, diagnosis("x"));
    expect([...m.files.keys()].some((k) => k.startsWith("reports/"))).toBe(false);
  });

  it("saves nothing when the upload was checked again since (an older diagnosis finishing late)", async () => {
    const m = memory();
    const old = check(1.314, 103.764);
    m.files.set(`uploads/${A}/check.json`, { ...old, startSec: 60 });
    await saveReport(m.storage, A, checkKey(old), old, diagnosis("old"));
    expect([...m.files.keys()].some((k) => k.startsWith("reports/"))).toBe(false);
  });
});

describe("a late diagnosis for an older check", () => {
  it("does not erase the newer check's report", async () => {
    const m = memory();
    const old = check(1.314, 103.764);
    const newer = { ...check(1.315, 103.765), startSec: 60 };
    m.files.set(`uploads/${A}/check.json`, old);
    // The old run passes its "still the latest check" test, then stalls before writing.
    let release: () => void = () => {};
    const write = m.storage.writeJson;
    m.storage.writeJson = vi.fn(async (p: string, d: unknown) => {
      if (p === reportPath(A, checkKey(old))) await new Promise<void>((r) => (release = r));
      return write(p, d);
    });
    const oldSave = saveReport(m.storage, A, checkKey(old), old, diagnosis("old"), new Date("2026-12-05T01:00:00Z"));
    await vi.waitFor(() => expect(m.storage.writeJson).toHaveBeenCalled());

    m.files.set(`uploads/${A}/check.json`, newer);
    await saveReport(m.storage, A, checkKey(newer), newer, diagnosis("new"), new Date("2026-12-05T02:00:00Z"));
    expect((await findReports(m.storage, CLEMENTI)).map((r) => r.summary)).toEqual(["new"]);

    release();
    await oldSave;
    expect((await findReports(m.storage, CLEMENTI)).map((r) => r.summary)).toEqual(["new"]);
  });
});

describe("findReports", () => {
  it("returns diagnosed reports inside the box, newest first, without listing anything outside reports/", async () => {
    const m = memory();
    await diagnosed(m, A, 1.314, 103.764, "2026-12-05T01:00:00Z", "older");
    await diagnosed(m, B, 1.315, 103.765, "2026-12-05T02:00:00Z", "newer");
    await diagnosed(m, C, 1.35, 103.9, "2026-12-05T03:00:00Z", "outside");
    const found = await findReports(m.storage, CLEMENTI);
    expect(found).toEqual([
      { uploadId: B, label: "Clementi Ave 3", lat: 1.315, lng: 103.765, summary: "newer", createdAt: "2026-12-05T02:00:00.000Z" },
      { uploadId: A, label: "Clementi Ave 3", lat: 1.314, lng: 103.764, summary: "older", createdAt: "2026-12-05T01:00:00.000Z" },
    ]);
    expect(m.storage.list).toHaveBeenCalledWith("reports/");
  });

  it("hides a report whose upload was checked again with another place until that check is diagnosed", async () => {
    const m = memory();
    await diagnosed(m, A, 1.314, 103.764, "2026-12-05T01:00:00Z");
    m.files.set(`uploads/${A}/check.json`, check(1.35, 103.9));
    expect(await findReports(m.storage, CLEMENTI)).toEqual([]);
  });

  it("rounds coordinates to 3 decimals in the answer but tests the box with the exact ones, and keeps them exact in storage", async () => {
    const m = memory();
    // 1.31904 rounds to 1.319, the box's edge, but the exact point is outside it.
    await diagnosed(m, A, 1.31904, 103.76449, "2026-12-05T01:00:00Z");
    await diagnosed(m, B, 1.31449, 103.76451, "2026-12-05T02:00:00Z");
    const found = await findReports(m.storage, CLEMENTI);
    expect(found.map((r) => [r.uploadId, r.lat, r.lng])).toEqual([[B, 1.314, 103.765]]);
    const c = check(1.31449, 103.76451);
    expect(m.files.get(reportPath(B, checkKey(c)))).toMatchObject({ lat: 1.31449, lng: 103.76451 });
  });

  it("includes points on the edge of the box", async () => {
    const m = memory();
    await diagnosed(m, A, 1.31, 103.76, "2026-12-05T01:00:00Z");
    expect(await findReports(m.storage, CLEMENTI)).toHaveLength(1);
  });
});

function app(m: ReturnType<typeof memory>, diagnoseAnswer = diagnosis("Short right-turn pocket")) {
  return buildApp({
    storage: m.storage,
    gemini: { checkVideo: vi.fn() },
    diagnoser: { diagnose: vi.fn(async () => JSON.stringify(diagnoseAnswer)) },
    sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
  });
}

describe("GET /api/reports", () => {
  it("answers with rounded coordinates and leaves out a report just outside the box", async () => {
    const m = memory();
    await diagnosed(m, A, 1.31449, 103.76451, "2026-12-05T01:00:00Z");
    await diagnosed(m, B, 1.31904, 103.76449, "2026-12-05T02:00:00Z");
    const res = await app(m).inject({ method: "GET", url: "/api/reports?bbox=103.76,1.31,103.769,1.319" });
    expect(res.json().reports.map((r: { uploadId: string; lat: number; lng: number }) => [r.uploadId, r.lat, r.lng])).toEqual([
      [A, 1.314, 103.765],
    ]);
  });

  it("returns 400 without a usable bbox", async () => {
    const res = await app(memory()).inject({ method: "GET", url: "/api/reports?bbox=1,2,3" });
    expect(res.statusCode).toBe(400);
  });

  it("returns a retryable 502 when storage fails", async () => {
    const m = memory();
    m.storage.list = vi.fn(async () => Promise.reject(new Error("gcs down")));
    const res = await app(m).inject({ method: "GET", url: "/api/reports?bbox=103.76,1.31,103.769,1.319" });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ retryable: true });
  });

  it("finds a commuter's video once it is diagnosed, and not before", async () => {
    const m = memory();
    m.files.set(`uploads/${A}/meta.json`, { videoPath: `uploads/${A}/video.mp4`, videoMimeType: "video/mp4", durationSec: 252 });
    m.files.set(`uploads/${A}/video.mp4`, "bytes");
    m.files.set(`uploads/${A}/check.json`, check(1.314, 103.764));
    const url = "/api/reports?bbox=103.76,1.31,103.769,1.319";

    const before = await app(m).inject({ method: "GET", url });
    expect(before.json()).toEqual({ reports: [] });

    const diag = await app(m).inject({ method: "POST", url: `/api/uploads/${A}/diagnose` });
    expect(diag.statusCode).toBe(200);
    const after = await app(m).inject({ method: "GET", url });
    expect(after.json().reports).toEqual([
      expect.objectContaining({ uploadId: A, label: "Clementi Ave 3", lat: 1.314, lng: 103.764, summary: "Short right-turn pocket" }),
    ]);
  });

  it("still returns the diagnosis when saving the report fails", async () => {
    const m = memory();
    m.files.set(`uploads/${A}/meta.json`, { videoPath: `uploads/${A}/video.mp4`, videoMimeType: "video/mp4", durationSec: 252 });
    m.files.set(`uploads/${A}/check.json`, check(1.314, 103.764));
    const write = m.storage.writeJson;
    m.storage.writeJson = vi.fn(async (p: string, d: unknown) => (p.startsWith("reports/") ? Promise.reject(new Error("gcs")) : write(p, d)));
    const res = await app(m).inject({ method: "POST", url: `/api/uploads/${A}/diagnose` });
    expect(res.statusCode).toBe(200);
  });
});

describe("two instances diagnosing the same check at once", () => {
  it("both use the first saved answer, so the listed summary and the stored turn counts agree", async () => {
    const m = memory();
    m.files.set(`uploads/${A}/meta.json`, { videoPath: `uploads/${A}/video.mp4`, videoMimeType: "video/mp4", durationSec: 252 });
    m.files.set(`uploads/${A}/check.json`, check(1.314, 103.764));
    const answer = (summary: string, n: number) => JSON.stringify({ ...diagnosis(summary), turnCounts: [{ approach: "x", left: n, straight: n, right: n, perMinutes: 3 }] });
    let releaseSlow: (t: string) => void = () => {};
    const make = (diagnose: () => Promise<string>) =>
      buildApp({
        storage: m.storage,
        gemini: { checkVideo: vi.fn() },
        diagnoser: { diagnose: vi.fn(diagnose) },
        sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
      });
    const slowApp = make(() => new Promise((r) => (releaseSlow = r)));
    const fastApp = make(async () => answer("fast", 1));

    const slow = slowApp.inject({ method: "POST", url: `/api/uploads/${A}/diagnose` });
    await vi.waitFor(() => expect(m.storage.readJson).toHaveBeenCalledWith(diagnosisPath(A, checkKey(check(1.314, 103.764)))));
    const fast = await fastApp.inject({ method: "POST", url: `/api/uploads/${A}/diagnose` });
    releaseSlow(answer("slow", 99));
    const late = await slow;

    expect(fast.json().summary).toBe("fast");
    expect(late.json().summary).toBe("fast");
    const stored = m.files.get(diagnosisPath(A, checkKey(check(1.314, 103.764)))) as Diagnosis;
    expect(stored.turnCounts[0].left).toBe(1);
    expect((await findReports(m.storage, CLEMENTI)).map((r) => r.summary)).toEqual(["fast"]);
  });
});

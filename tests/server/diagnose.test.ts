import Fastify from "fastify";
import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { buildApp, type Deps } from "../../src/server/app";
import { buildDiagnoseParts, checkKey, diagnosisPath, parseDiagnosis, registerDiagnose, type Diagnoser } from "../../src/server/diagnose";
import { createFakeDiagnoser } from "../../src/server/fakeCloud";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const meta = {
  videoPath: `uploads/${ID}/video.mp4`,
  videoMimeType: "video/mp4",
  durationSec: 252,
  voicePath: `uploads/${ID}/voice.webm`,
  voiceMimeType: "audio/webm",
  createdAt: "2026-12-05T00:00:00.000Z",
};
const checkFile = {
  check: { ok: true, junctionType: "4-way signalised", trafficVisible: true, cameraStable: true, problems: [] },
  startSec: 30,
  endSec: 210,
  note: "right-turn queue backs up past the bus stop",
  place: "Clementi Ave 3 / Commonwealth Ave West",
};

/** Gemini's answer: green times come as a list because the response schema can't express a map. */
const raw = {
  summary: "Right turners spill out of a short pocket and block the straight lane.",
  causes: [
    {
      title: "Short right-turn pocket",
      explanation: "The pocket holds about 6 cars, so the queue blocks the inner straight lane.",
      evidence: [
        { atSec: 74, what: "Queue reaches past the pocket" },
        { atSec: 12, what: "Before the kept part" },
      ],
    },
  ],
  turnCounts: [{ approach: "Commonwealth Ave West eastbound", left: 12, straight: 80, right: 41, perMinutes: 3 }],
  signal: { cycleSec: 120, green: [{ approach: "Commonwealth Ave West eastbound", sec: 40 }] },
  confidence: "medium",
};
const parsed = {
  ...raw,
  signal: { cycleSec: 120, greenSec: { "Commonwealth Ave West eastbound": 40 } },
};
/** What the route returns for a 30-210 s trim: the moment at 12 s is outside it and dropped. */
const diagnosis = {
  ...parsed,
  causes: [{ ...raw.causes[0], evidence: [{ atSec: 74, what: "Queue reaches past the pocket" }] }],
};

function deps(files: Record<string, unknown>, answer: string | Error | (() => Promise<string>) = JSON.stringify(raw)) {
  const store = new Map(Object.entries(files));
  const diagnoser: Diagnoser = {
    diagnose: vi.fn(async () => {
      if (typeof answer === "function") return answer();
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  const d: Deps = {
    storage: {
      createUploadUrl: vi.fn(async () => "https://upload"),
      createReadUrl: vi.fn(async () => "https://read"),
      exists: vi.fn(async (path: string) => path.endsWith(".mp4") || path.endsWith(".webm") || store.has(path)),
      writeJson: vi.fn(async (path: string, data: unknown) => {
        store.set(path, data);
      }),
      readJson: vi.fn(async (path: string) => (store.get(path) ?? null) as never),
      createJson: vi.fn(async (p: string, d: unknown) => (store.has(p) ? false : (store.set(p, structuredClone(d)), true))),
      list: vi.fn(async (prefix: string) => [...store.keys()].filter((k) => k.startsWith(prefix))),
      gsUri: (path: string) => `gs://bucket/${path}`,
    },
    gemini: { checkVideo: vi.fn() },
    diagnoser,
    sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
  };
  return { d, diagnoser, store };
}

const checked = () => ({ [`uploads/${ID}/meta.json`]: meta, [`uploads/${ID}/check.json`]: checkFile });
const post = (d: Deps, id = ID) => buildApp(d).inject({ method: "POST", url: `/api/uploads/${id}/diagnose` });

describe("POST /api/uploads/:id/diagnose", () => {
  it("returns 404 for an unknown upload", async () => {
    const { d, diagnoser } = deps({});
    expect((await post(d)).statusCode).toBe(404);
    expect((await post(d, "not-an-id")).statusCode).toBe(404);
    expect(diagnoser.diagnose).not.toHaveBeenCalled();
  });

  it("returns 409 when the video has not been checked yet", async () => {
    const { d, diagnoser } = deps({ [`uploads/${ID}/meta.json`]: meta });
    const res = await post(d);
    expect(res.statusCode).toBe(409);
    expect(diagnoser.diagnose).not.toHaveBeenCalled();
  });

  it("sends the kept part, note, place and voice note to Gemini, and saves the diagnosis", async () => {
    const { d, diagnoser, store } = deps(checked());
    const res = await post(d);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(diagnosis);
    expect(diagnoser.diagnose).toHaveBeenCalledWith({
      videoUri: `gs://bucket/uploads/${ID}/video.mp4`,
      videoMimeType: "video/mp4",
      startSec: 30,
      endSec: 210,
      note: checkFile.note,
      place: checkFile.place,
      voiceUri: `gs://bucket/uploads/${ID}/voice.webm`,
      voiceMimeType: "audio/webm",
    });
    expect(store.get(diagnosisPath(ID, checkKey(checkFile)))).toEqual(diagnosis);
  });

  it("returns the saved diagnosis on a repeat call without asking Gemini again", async () => {
    const { d, diagnoser } = deps(checked());
    await post(d);
    const again = await post(d);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(diagnosis);
    expect(diagnoser.diagnose).toHaveBeenCalledTimes(1);
  });

  it("returns a retryable 502 and saves nothing when Gemini's answer is malformed", async () => {
    const { d, store } = deps(checked(), JSON.stringify({ summary: "x", causes: "lots" }));
    const res = await post(d);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ retryable: true });
    expect([...store.keys()].some((k) => k.includes("diagnosis"))).toBe(false);
  });

  it("asks again when the video was checked again with another trim", async () => {
    const { d, diagnoser, store } = deps(checked());
    await post(d);
    store.set(`uploads/${ID}/check.json`, { ...checkFile, startSec: 90, endSec: 180 });
    const res = await post(d);
    expect(res.statusCode).toBe(200);
    expect(diagnoser.diagnose).toHaveBeenCalledTimes(2);
    expect(diagnoser.diagnose).toHaveBeenLastCalledWith(expect.objectContaining({ startSec: 90, endSec: 180 }));
  });

  it("does not hand an answer for an older check to the new check, when the recheck lands mid-diagnosis", async () => {
    let finish: (t: string) => void = () => {};
    const { d, diagnoser, store } = deps(checked(), () => new Promise((r) => (finish = r)));
    const app = buildApp(d);
    const first = app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    await vi.waitFor(() => expect(diagnoser.diagnose).toHaveBeenCalledTimes(1));
    store.set(`uploads/${ID}/check.json`, { ...checkFile, startSec: 90, endSec: 180 });
    finish(JSON.stringify(raw));
    expect((await first).statusCode).toBe(200);

    (diagnoser.diagnose as ReturnType<typeof vi.fn>).mockResolvedValueOnce(JSON.stringify({ ...raw, summary: "new" }));
    const second = await app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    expect(second.json().summary).toBe("new");
    expect(diagnoser.diagnose).toHaveBeenCalledTimes(2);
  });

  it("an older run finishing after the new check's answer does not evict it", async () => {
    let finishOld: (t: string) => void = () => {};
    const { d, diagnoser, store } = deps(checked(), () => new Promise((r) => (finishOld = r)));
    const app = buildApp(d);
    const old = app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    await vi.waitFor(() => expect(diagnoser.diagnose).toHaveBeenCalledTimes(1));

    store.set(`uploads/${ID}/check.json`, { ...checkFile, startSec: 90, endSec: 180 });
    (diagnoser.diagnose as ReturnType<typeof vi.fn>).mockResolvedValueOnce(JSON.stringify({ ...raw, summary: "new" }));
    const fresh = await app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    expect(fresh.json().summary).toBe("new");

    finishOld(JSON.stringify(raw));
    expect((await old).statusCode).toBe(200);

    const again = await app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    expect(again.json().summary).toBe("new");
    expect(diagnoser.diagnose).toHaveBeenCalledTimes(2);
  });

  it("shares one Gemini call between overlapping requests for the same check", async () => {
    let finish: (t: string) => void = () => {};
    const { d, diagnoser } = deps(checked(), () => new Promise((r) => (finish = r)));
    const app = buildApp(d);
    const a = app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    const b = app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    await vi.waitFor(() => expect(diagnoser.diagnose).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    finish(JSON.stringify(raw));
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.json()).toEqual(diagnosis);
    expect(rb.json()).toEqual(diagnosis);
    expect(diagnoser.diagnose).toHaveBeenCalledTimes(1);
  });

  it("can try again after a failed attempt", async () => {
    const { d, diagnoser } = deps(checked(), new Error("quota"));
    const app = buildApp(d);
    expect((await app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` })).statusCode).toBe(502);
    (diagnoser.diagnose as ReturnType<typeof vi.fn>).mockResolvedValueOnce(JSON.stringify(raw));
    expect((await app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` })).statusCode).toBe(200);
  });

  it("returns 502 and saves nothing when one evidence item is malformed", async () => {
    const bad = { ...raw, causes: [raw.causes[0], { ...raw.causes[0], evidence: [{ atSec: "soon", what: "x" }] }] };
    const { d, store } = deps(checked(), JSON.stringify(bad));
    expect((await post(d)).statusCode).toBe(502);
    expect([...store.keys()].some((k) => k.includes("diagnosis"))).toBe(false);
  });

  it.each([
    ["a malformed answer", JSON.stringify({ summary: "SECRET-NOTE-MARKER", causes: "x" }), "malformed_answer"],
    ["a failed Gemini call", new Error("upstream body: SECRET-NOTE-MARKER"), "gemini_call_failed"],
  ])("keeps the text of %s out of the logs and the response", async (_name, answer, code) => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const { d } = deps(checked(), answer);
    const app = Fastify({ logger: { level: "info", stream } });
    registerDiagnose(app, { storage: d.storage, diagnoser: d.diagnoser! });
    const res = await app.inject({ method: "POST", url: `/api/uploads/${ID}/diagnose` });
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain("SECRET-NOTE-MARKER");
    expect(lines.join("")).toContain(code);
    expect(lines.join("")).not.toContain("SECRET-NOTE-MARKER");
  });

  it("returns a retryable 502 when Gemini fails", async () => {
    const { d } = deps(checked(), new Error("quota"));
    const res = await post(d);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ retryable: true });
  });

  it("leaves out the note, place and voice when the upload has none", async () => {
    const { voicePath: _v, voiceMimeType: _m, ...noVoice } = meta;
    const { d, diagnoser } = deps({
      [`uploads/${ID}/meta.json`]: noVoice,
      [`uploads/${ID}/check.json`]: { ...checkFile, note: "", place: "" },
    });
    await post(d);
    expect(diagnoser.diagnose).toHaveBeenCalledWith({
      videoUri: `gs://bucket/uploads/${ID}/video.mp4`,
      videoMimeType: "video/mp4",
      startSec: 30,
      endSec: 210,
    });
  });
});

describe("buildDiagnoseParts", () => {
  const input = {
    videoUri: "gs://b/v.mp4",
    videoMimeType: "video/mp4",
    startSec: 30,
    endSec: 210,
    note: "right-turn queue backs up",
    place: "Clementi Ave 3",
    voiceUri: "gs://b/voice.webm",
    voiceMimeType: "audio/webm",
  };
  const text = (parts: object[]) => parts.map((p) => (p as { text?: string }).text ?? "").join("\n");

  it("trims the video with start and end offsets at 1 frame per second", () => {
    expect(buildDiagnoseParts(input)[0]).toEqual({
      fileData: { fileUri: "gs://b/v.mp4", mimeType: "video/mp4" },
      videoMetadata: { startOffset: "30s", endOffset: "210s", fps: 1 },
    });
  });

  it("includes the voice note, note, place and the kept range in the prompt", () => {
    const parts = buildDiagnoseParts(input);
    expect(parts).toContainEqual({ fileData: { fileUri: "gs://b/voice.webm", mimeType: "audio/webm" } });
    const prompt = text(parts);
    expect(prompt).toContain("Commuter's note: right-turn queue backs up");
    expect(prompt).toContain("Place given by the commuter: Clementi Ave 3");
    expect(prompt).toContain("0:30 to 3:30");
    expect(prompt).toContain("unknown");
  });

  it("leaves out the voice note, note and place when there are none", () => {
    const parts = buildDiagnoseParts({ videoUri: "gs://b/v.mp4", videoMimeType: "video/mp4", startSec: 0, endSec: 60 });
    expect(parts).toHaveLength(2);
    expect(text(parts)).not.toContain("Commuter's note");
    expect(text(parts)).not.toContain("Place given");
  });
});

describe("parseDiagnosis", () => {
  it("turns Gemini's list of green times into a map by approach", () => {
    expect(parseDiagnosis(JSON.stringify(raw))).toEqual(parsed);
  });

  it("keeps a missing signal as null and a signal with no timings as empty", () => {
    expect(parseDiagnosis(JSON.stringify({ ...raw, signal: null }))?.signal).toBeNull();
    expect(parseDiagnosis(JSON.stringify({ ...raw, signal: undefined }))?.signal).toBeNull();
    expect(parseDiagnosis(JSON.stringify({ ...raw, signal: {} }))?.signal).toEqual({});
  });

  it.each([
    ["not JSON", "{oops"],
    ["no summary", JSON.stringify({ ...raw, summary: 3 })],
    ["causes not a list", JSON.stringify({ ...raw, causes: "lots" })],
    ["evidence without a time", JSON.stringify({ ...raw, causes: [{ ...raw.causes[0], evidence: [{ what: "x" }] }] })],
    ["negative time", JSON.stringify({ ...raw, causes: [{ ...raw.causes[0], evidence: [{ atSec: -1, what: "x" }] }] })],
    ["fractional count", JSON.stringify({ ...raw, turnCounts: [{ ...raw.turnCounts[0], left: 2.5 }] })],
    ["count as text", JSON.stringify({ ...raw, turnCounts: [{ ...raw.turnCounts[0], left: "unknown" }] })],
    ["unknown confidence", JSON.stringify({ ...raw, confidence: "sure" })],
    ["green time as text", JSON.stringify({ ...raw, signal: { green: [{ approach: "x", sec: "40" }] } })],
  ])("returns null for %s", (_name, text) => {
    expect(parseDiagnosis(text)).toBeNull();
  });
});

describe("fake diagnoser", () => {
  it("answers with a diagnosis the parser accepts, with every moment inside the kept part", async () => {
    const text = await createFakeDiagnoser(0).diagnose({ videoUri: "x", videoMimeType: "video/mp4", startSec: 30, endSec: 150 });
    const d = parseDiagnosis(text)!;
    const times = d.causes.flatMap((c) => c.evidence.map((e) => e.atSec));
    expect(times.length).toBeGreaterThan(0);
    expect(times.every((t) => t >= 30 && t <= 150)).toBe(true);
  });
});

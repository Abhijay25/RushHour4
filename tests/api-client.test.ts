import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retryCheck, runUpload, useSampleVideo, type SelectedDraft } from "../src/client/api";
import { reduce, type Action, type UploadState } from "../src/client/uploadState";
import type { VoiceNote } from "../src/client/device/voiceRecorder";

const VIDEO_URL = "https://storage.test/video-session";
const VOICE_URL = "https://storage.test/voice-session";
const goodCheck = { ok: true, junctionType: "4-way", trafficVisible: true, cameraStable: true, problems: [] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Call = { url: string; init: RequestInit };

function fakeServer(opts: { videoFails?: boolean; complete?: () => Response | Promise<Response> } = {}) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "/api/uploads") {
      const body = JSON.parse(String(init.body));
      return json({ uploadId: "u1", videoUploadUrl: VIDEO_URL, voiceUploadUrl: body.voice ? VOICE_URL : undefined });
    }
    if (url === "/api/uploads/sample") return json({ uploadId: "s1", durationSec: 240 });
    if (url === VIDEO_URL) {
      if (opts.videoFails) throw new TypeError("Failed to fetch");
      return new Response("{}", { status: 200 });
    }
    if (url === VOICE_URL) return new Response("{}", { status: 200 });
    if (url.endsWith("/complete")) return opts.complete ? opts.complete() : json({ uploadId: "u1", check: goodCheck });
    throw new Error(`unexpected ${url}`);
  });
  vi.stubGlobal("fetch", fetchFn);
  return { calls, fetchFn };
}

const videoFile = new File([new Uint8Array(300)], "clip.mp4", { type: "video/mp4" });
const voice: VoiceNote = { blob: new Blob([new Uint8Array(100)]), mimeType: "audio/mp4", durationSec: 12 };

const selected: SelectedDraft = {
  status: "selected",
  video: { fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: 300 },
  durationSec: 252,
  trim: { startSec: 30, endSec: 210 },
  note: "queue backs up",
  place: "Clementi Ave 3",
};

function recorder(start: UploadState = selected) {
  const actions: Action[] = [];
  let state = start;
  const dispatch = (a: Action) => {
    actions.push(a);
    state = reduce(state, a);
  };
  return { actions, dispatch, get state() { return state; } };
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("runUpload", () => {
  it("creates the upload, sends the video, then asks for the check, in that order", async () => {
    const { calls } = fakeServer();
    const r = recorder();
    await runUpload({ state: selected, videoFile, dispatch: r.dispatch, signal: new AbortController().signal });

    expect(r.actions.map((a) => a.type)).toEqual(["startUpload", "progress", "uploaded", "checked"]);
    expect(r.state.status).toBe("ready");

    expect(calls[0].url).toBe("/api/uploads");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      video: { fileName: "clip.mp4", sizeBytes: 300, mimeType: "video/mp4", durationSec: 252 },
    });
    expect(calls[1].url).toBe(VIDEO_URL);
    expect(calls[2].url).toBe("/api/uploads/u1/complete");
    expect(JSON.parse(String(calls[2].init.body))).toEqual({
      startSec: 30,
      endSec: 210,
      note: "queue backs up",
      place: "Clementi Ave 3",
    });
  });

  it("uploads the voice note too and counts it in the percentage by bytes", async () => {
    const { calls } = fakeServer();
    const r = recorder();
    await runUpload({ state: selected, videoFile, voice, dispatch: r.dispatch, signal: new AbortController().signal });

    expect(JSON.parse(String(calls[0].init.body)).voice).toEqual({ mimeType: "audio/mp4", sizeBytes: 100 });
    expect(calls.map((c) => c.url)).toContain(VOICE_URL);
    const percents = r.actions.flatMap((a) => (a.type === "progress" ? [a.percent] : []));
    // 300 video bytes of 400 total, then the 100 voice bytes.
    expect(percents).toEqual([75, 100]);
    expect(r.state.status).toBe("ready");
  });

  it("ends in error after 3 network failures", async () => {
    vi.useFakeTimers();
    fakeServer({ videoFails: true });
    const r = recorder();
    const done = runUpload({ state: selected, videoFile, dispatch: r.dispatch, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(r.actions.filter((a) => a.type === "networkError").length).toBeGreaterThanOrEqual(1);
    expect(r.state.status).toBe("error");
    expect(r.actions.some((a) => a.type === "uploaded")).toBe(false);
  });

  it("turns a server 502 on the check into checkFailed with the server's message", async () => {
    fakeServer({ complete: () => json({ message: "Something went wrong on our side.", retryable: true }, 502) });
    const r = recorder();
    await runUpload({ state: selected, videoFile, dispatch: r.dispatch, signal: new AbortController().signal });
    expect(r.actions.at(-1)).toEqual({ type: "checkFailed", message: "Something went wrong on our side." });
    expect(r.state).toMatchObject({ status: "error", uploaded: true, uploadId: "u1" });
  });

  it("stops quietly on abort and dispatches nothing after it", async () => {
    let release!: (r: Response) => void;
    fakeServer({ complete: () => new Promise<Response>((res) => (release = res)) });
    const r = recorder();
    const ctrl = new AbortController();
    const done = runUpload({ state: selected, videoFile, dispatch: r.dispatch, signal: ctrl.signal });
    await vi.waitFor(() => expect(release).toBeDefined());
    const before = r.actions.length;
    ctrl.abort();
    release(json({ uploadId: "u1", check: goodCheck }));
    await expect(done).resolves.toBeUndefined();
    expect(r.actions.length).toBe(before);
  });

  it("passes the abort signal to every request", async () => {
    const { calls } = fakeServer();
    const ctrl = new AbortController();
    await runUpload({ state: selected, videoFile, voice, dispatch: () => {}, signal: ctrl.signal });
    for (const c of calls) expect(c.init.signal).toBe(ctrl.signal);
  });
});

describe("useSampleVideo", () => {
  it("creates a sample upload and points the preview at /sample.mp4", async () => {
    const { calls } = fakeServer();
    await expect(useSampleVideo()).resolves.toEqual({ uploadId: "s1", durationSec: 240, previewUrl: "/sample.mp4" });
    expect(calls[0].init.method).toBe("POST");
  });
});

describe("retryCheck", () => {
  const args = { uploadId: "u1", startSec: 30, endSec: 210, note: "n", place: "p" };

  it("asks for the check again and dispatches checked", async () => {
    const { calls } = fakeServer();
    const actions: Action[] = [];
    await retryCheck({ ...args, dispatch: (a) => actions.push(a) });
    expect(calls[0].url).toBe("/api/uploads/u1/complete");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ startSec: 30, endSec: 210, note: "n", place: "p" });
    expect(actions).toEqual([{ type: "checked", check: goodCheck }]);
  });

  it("dispatches checkFailed with the server's message on a 409", async () => {
    fakeServer({ complete: () => json({ message: "The video hasn't finished uploading yet." }, 409) });
    const actions: Action[] = [];
    await retryCheck({ ...args, dispatch: (a) => actions.push(a) });
    expect(actions).toEqual([{ type: "checkFailed", message: "The video hasn't finished uploading yet." }]);
  });

  it("dispatches checkFailed when the server can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const actions: Action[] = [];
    await retryCheck({ ...args, dispatch: (a) => actions.push(a) });
    expect(actions).toHaveLength(1);
    expect(actions[0].type).toBe("checkFailed");
  });
});

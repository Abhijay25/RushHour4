import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retryCheck, runUpload, useSampleVideo, type SelectedDraft } from "../src/client/api";
import { reduce, type Action, type UploadState } from "../src/client/uploadState";
import { CHUNK_BYTES } from "../src/client/resumableUpload";
import type { VoiceNote } from "../src/client/device/voiceRecorder";

const VIDEO_URL = "https://storage.test/video-session";
const VOICE_URL = "https://storage.test/voice-session";
const goodCheck = { ok: true, junctionType: "4-way", trafficVisible: true, cameraStable: true, problems: [] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Call = { url: string; init: RequestInit };

function fakeServer(
  opts: {
    videoFails?: boolean;
    complete?: () => Response | Promise<Response>;
    create?: (body: { voice?: unknown }) => Response | Promise<Response>;
    storage?: (url: string, init: RequestInit) => Response | Promise<Response>;
  } = {},
) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "/api/uploads") {
      const body = JSON.parse(String(init.body));
      if (opts.create) return opts.create(body);
      return json({ uploadId: "u1", videoUploadUrl: VIDEO_URL, voiceUploadUrl: body.voice ? VOICE_URL : undefined });
    }
    if (url === "/api/uploads/sample") return json({ uploadId: "s1", durationSec: 240 });
    if (opts.storage && (url === VIDEO_URL || url === VOICE_URL)) return opts.storage(url, init);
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

describe("runUpload, bad input and bad answers", () => {
  const run = (state: SelectedDraft = selected, v?: VoiceNote) => {
    const r = recorder(state);
    return runUpload({ state, videoFile, voice: v, dispatch: r.dispatch, signal: new AbortController().signal }).then(() => r);
  };

  it("does nothing at all when the trim is invalid", async () => {
    const { fetchFn } = fakeServer();
    const bad = { ...selected, trim: { startSec: 100, endSec: 110 } };
    const r = await run(bad);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(r.actions).toEqual([]);
  });

  it("does nothing when the draft carries a trim error", async () => {
    const { fetchFn } = fakeServer();
    const r = await run({ ...selected, trimError: "Keep at least 30 seconds." });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(r.actions).toEqual([]);
  });

  it("does nothing when the video itself fails the local checks", async () => {
    const { fetchFn } = fakeServer();
    const r = await run({ ...selected, video: { ...selected.video, mimeType: "image/png" } });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(r.actions).toEqual([]);
  });

  it("skips an empty voice note instead of opening a session for it", async () => {
    const { calls } = fakeServer();
    const r = await run(selected, { blob: new Blob([]), mimeType: "audio/mp4", durationSec: 0 });
    expect(JSON.parse(String(calls[0].init.body)).voice).toBeUndefined();
    expect(calls.map((c) => c.url)).not.toContain(VOICE_URL);
    expect(r.state.status).toBe("ready");
  });

  it("shows the server's message when it refuses the upload", async () => {
    fakeServer({ create: () => json({ message: "That voice note is too long. Keep it under 2 minutes." }, 400) });
    const r = await run(selected, voice);
    expect(r.actions.at(-1)).toEqual({ type: "uploadFailed", message: "That voice note is too long. Keep it under 2 minutes." });
    expect(r.actions.some((a) => a.type === "networkError")).toBe(false);
    expect(r.state).toMatchObject({ status: "error", message: "That voice note is too long. Keep it under 2 minutes.", uploaded: false });
  });

  it("ends in the connection error when the server can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const r = await run();
    expect(r.actions.some((a) => a.type === "uploadFailed")).toBe(false);
    expect(r.state).toMatchObject({ status: "error", uploaded: false });
  });

  it("fails the upload when the create answer has no upload URL", async () => {
    const { calls } = fakeServer({ create: () => new Response("<html>hi</html>", { status: 200 }) });
    const r = await run();
    expect(calls).toHaveLength(1);
    expect(r.actions.at(-1)?.type).toBe("uploadFailed");
    expect(r.state.status).toBe("error");
  });

  it("fails the upload when a voice note was sent but no voice URL came back", async () => {
    const { calls } = fakeServer({ create: () => json({ uploadId: "u1", videoUploadUrl: VIDEO_URL }) });
    const r = await run(selected, voice);
    expect(calls.map((c) => c.url)).not.toContain("/api/uploads/u1/complete");
    expect(r.actions.some((a) => a.type === "uploaded")).toBe(false);
    expect(r.state.status).toBe("error");
  });

  it("turns a 200 HTML page from the check into checkFailed", async () => {
    fakeServer({ complete: () => new Response("<!doctype html><p>index</p>", { status: 200 }) });
    const r = await run();
    expect(r.actions.at(-1)?.type).toBe("checkFailed");
    expect(r.state).toMatchObject({ status: "error", uploaded: true, uploadId: "u1" });
  });

  it("turns a check with missing fields into checkFailed", async () => {
    fakeServer({ complete: () => json({ uploadId: "u1", check: { ok: true } }) });
    const r = await run();
    expect(r.actions.at(-1)?.type).toBe("checkFailed");
  });

  it("resumes a multi-chunk video after a drop and a 503, with voice attached, and ends ready", async () => {
    vi.useFakeTimers();
    const total = CHUNK_BYTES * 2 + 10;
    const big = new File([new Uint8Array(total)], "clip.mp4", { type: "video/mp4" });
    const received: Record<string, number> = { [VIDEO_URL]: 0, [VOICE_URL]: 0 };
    let call = 0;
    fakeServer({
      storage: (url, init) => {
        call++;
        if (call === 2) throw new TypeError("Failed to fetch");
        if (call === 4) return new Response(null, { status: 503 });
        const range = (init.headers as Record<string, string>)["Content-Range"];
        const size = Number(range.split("/")[1]);
        if (!range.startsWith("bytes */")) received[url] = Number(range.replace("bytes ", "").split("/")[0].split("-")[1]) + 1;
        if (received[url] === size) return new Response("{}", { status: 200 });
        return new Response(null, { status: 308, headers: received[url] ? { Range: `bytes=0-${received[url] - 1}` } : {} });
      },
    });
    const state = { ...selected, video: { ...selected.video, sizeBytes: total } };
    const r = recorder(state);
    const done = runUpload({ state, videoFile: big, voice, dispatch: r.dispatch, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(received[VIDEO_URL]).toBe(total);
    expect(received[VOICE_URL]).toBe(100);
    expect(r.actions.filter((a) => a.type === "networkError")).toHaveLength(2);
    const percents = r.actions.flatMap((a) => (a.type === "progress" ? [a.percent] : []));
    expect(percents.at(-1)).toBe(100);
    expect(r.state.status).toBe("ready");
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

  it("sends a picked place as {label, postal, lat, lng}", async () => {
    const { calls } = fakeServer();
    await retryCheck({ ...args, placePin: { postal: "129588", lat: 1.315, lng: 103.765 }, dispatch: () => {} });
    expect(JSON.parse(String(calls[0].init.body)).place).toEqual({ label: "p", postal: "129588", lat: 1.315, lng: 103.765 });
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

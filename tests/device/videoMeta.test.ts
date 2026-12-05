import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getVideoMeta } from "../../src/client/device/videoMeta";

// A fake <video> that fires events when the test says so.
class FakeVideo {
  duration = NaN;
  videoWidth = 640;
  videoHeight = 360;
  src = "";
  preload = "";
  muted = false;
  playsInline = false;
  seeks: number[] = [];
  private listeners: Record<string, Array<() => void>> = {};
  private _currentTime = 0;
  get currentTime() {
    return this._currentTime;
  }
  set currentTime(t: number) {
    this._currentTime = t;
    this.seeks.push(t);
  }
  addEventListener(type: string, fn: () => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  load() {}
  fire(type: string) {
    for (const fn of [...(this.listeners[type] ?? [])]) fn();
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  drawn: unknown[] = [];
  getContext() {
    return { drawImage: (v: unknown) => this.drawn.push(v) };
  }
  toDataURL() {
    return "data:image/jpeg;base64,POSTER";
  }
}

let video: FakeVideo;
let canvas: FakeCanvas;
const revoked: string[] = [];
const file = new File([new Uint8Array(10)], "clip.mov", { type: "video/quicktime" });

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  video = new FakeVideo();
  canvas = new FakeCanvas();
  revoked.length = 0;
  vi.stubGlobal("document", {
    createElement: (tag: string) => (tag === "video" ? video : canvas),
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:video-1");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => {
    revoked.push(u);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("getVideoMeta", () => {
  it("reads the duration and draws a poster frame at about 1s", async () => {
    const p = getVideoMeta(file);
    expect(video.src).toBe("blob:video-1");
    video.duration = 252.4;
    video.fire("loadedmetadata");
    expect(video.seeks.at(-1)).toBe(1);
    video.fire("seeked");
    await expect(p).resolves.toEqual({ durationSec: 252.4, posterUrl: "data:image/jpeg;base64,POSTER" });
    expect(canvas.drawn).toEqual([video]);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
  });

  it("revokes the video's object URL once done", async () => {
    const p = getVideoMeta(file);
    video.duration = 60;
    video.fire("loadedmetadata");
    video.fire("seeked");
    await p;
    expect(revoked).toContain("blob:video-1");
  });

  it("seeks to the middle of a clip shorter than 2 seconds", async () => {
    const p = getVideoMeta(file);
    video.duration = 1;
    video.fire("loadedmetadata");
    expect(video.seeks.at(-1)).toBe(0.5);
    video.fire("seeked");
    await p;
  });

  it("finds the duration of a webm that reports Infinity by seeking far ahead", async () => {
    const p = getVideoMeta(file);
    video.duration = Infinity;
    video.fire("loadedmetadata");
    expect(video.seeks.at(-1)).toBeGreaterThan(1e6);
    // The browser now knows the real length.
    video.duration = 95.2;
    video.fire("durationchange");
    video.fire("seeked");
    await flush();
    expect(video.seeks.at(-1)).toBe(1);
    video.fire("seeked");
    await expect(p).resolves.toEqual({ durationSec: 95.2, posterUrl: "data:image/jpeg;base64,POSTER" });
  });

  it("gives up after 10 seconds with a clear error and cleans up", async () => {
    vi.useFakeTimers();
    const p = getVideoMeta(file);
    const check = expect(p).rejects.toThrow(/took too long/i);
    await vi.advanceTimersByTimeAsync(10_000);
    await check;
    expect(revoked).toContain("blob:video-1");
    expect(video.src).toBe("");
  });

  it("rejects when the browser cannot read the file", async () => {
    const p = getVideoMeta(file);
    video.fire("error");
    await expect(p).rejects.toThrow(/couldn't read this video/i);
    expect(revoked).toContain("blob:video-1");
  });
});

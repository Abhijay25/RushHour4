import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVoiceRecorder, type VoiceNote } from "../../src/client/device/voiceRecorder";

class FakeTrack {
  stopped = false;
  stop() {
    this.stopped = true;
  }
}

class FakeStream {
  tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
}

let supported: string[] = [];
let recorders: FakeMediaRecorder[] = [];

class FakeMediaRecorder {
  static isTypeSupported(t: string) {
    return supported.includes(t);
  }
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    public stream: FakeStream,
    public options: { mimeType?: string },
  ) {
    recorders.push(this);
  }
  get mimeType() {
    return this.options.mimeType ?? "";
  }
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array(100)]) });
    queueMicrotask(() => this.onstop?.());
  }
}

let stream: FakeStream;
let getUserMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  supported = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"];
  recorders = [];
  stream = new FakeStream();
  getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const make = (maxSec = 120) => {
  const ticks: number[] = [];
  const autoStops: VoiceNote[] = [];
  const rec = createVoiceRecorder({ maxSec, onTick: (s) => ticks.push(s), onAutoStop: (n) => autoStops.push(n) });
  return { rec, ticks, autoStops };
};

describe("voice recorder", () => {
  it("records opus webm where supported and returns the note on stop", async () => {
    const { rec, ticks } = make();
    await rec.start();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(recorders[0].options.mimeType).toBe("audio/webm;codecs=opus");
    await vi.advanceTimersByTimeAsync(3000);
    expect(ticks).toEqual([1, 2, 3]);
    const note = await rec.stop();
    expect(note.mimeType).toBe("audio/webm;codecs=opus");
    expect(note.blob.size).toBe(100);
    expect(note.durationSec).toBe(3);
  });

  it("picks audio/mp4 on Safari", async () => {
    supported = ["audio/mp4"];
    const { rec } = make();
    await rec.start();
    expect(recorders[0].options.mimeType).toBe("audio/mp4");
    expect((await rec.stop()).mimeType).toBe("audio/mp4");
  });

  it("falls back to audio/ogg", async () => {
    supported = ["audio/ogg"];
    const { rec } = make();
    await rec.start();
    expect(recorders[0].options.mimeType).toBe("audio/ogg");
  });

  it("stops by itself at maxSec and hands over the note", async () => {
    const { rec, autoStops, ticks } = make(5);
    await rec.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ticks.at(-1)).toBe(5);
    expect(autoStops).toHaveLength(1);
    expect(autoStops[0].durationSec).toBe(5);
    expect(stream.tracks[0].stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ticks.at(-1)).toBe(5);
  });

  it("releases the mic on stop", async () => {
    const { rec } = make();
    await rec.start();
    await rec.stop();
    expect(stream.tracks[0].stopped).toBe(true);
  });

  it("releases the mic on cancel and never calls onAutoStop", async () => {
    const { rec, autoStops } = make(5);
    await rec.start();
    rec.cancel();
    expect(stream.tracks[0].stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(autoStops).toHaveLength(0);
  });

  it("rejects with PermissionDenied when the user blocks the mic", async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    const { rec } = make();
    await expect(rec.start()).rejects.toMatchObject({ name: "PermissionDenied" });
  });

  it("rejects with Unsupported when MediaRecorder is missing", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    const { rec } = make();
    await expect(rec.start()).rejects.toMatchObject({ name: "Unsupported" });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("rejects with Unsupported when getUserMedia is missing", async () => {
    vi.stubGlobal("navigator", {});
    const { rec } = make();
    await expect(rec.start()).rejects.toMatchObject({ name: "Unsupported" });
  });

  it("releases the mic if cancelled while the permission prompt is open", async () => {
    let grant!: (s: FakeStream) => void;
    getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
    const { rec } = make();
    const started = rec.start();
    rec.cancel();
    grant(stream);
    await started.catch(() => {});
    expect(stream.tracks[0].stopped).toBe(true);
    expect(recorders).toHaveLength(0);
  });
});

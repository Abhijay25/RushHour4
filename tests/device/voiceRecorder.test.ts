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
let knobs: { throwInCtor?: boolean; throwOnStart?: boolean; dataSize: number } = { dataSize: 100 };
let recorders: FakeMediaRecorder[] = [];

class FakeMediaRecorder {
  static isTypeSupported(t: string) {
    return supported.includes(t);
  }
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    public stream: FakeStream,
    public options: { mimeType?: string },
  ) {
    if (knobs.throwInCtor) throw new Error("NotSupportedError");
    recorders.push(this);
  }
  get mimeType() {
    return this.options.mimeType ?? "";
  }
  start() {
    if (knobs.throwOnStart) throw new Error("InvalidStateError");
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array(knobs.dataSize)]) });
    queueMicrotask(() => this.onstop?.());
  }
}

let stream: FakeStream;
let getUserMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  supported = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"];
  recorders = [];
  knobs = { dataSize: 100 };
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

  it("releases the mic when the recorder can't be created", async () => {
    knobs.throwInCtor = true;
    const { rec } = make();
    await expect(rec.start()).rejects.toThrow();
    expect(stream.tracks[0].stopped).toBe(true);
  });

  it("releases the mic when the recorder fails to start", async () => {
    knobs.throwOnStart = true;
    const { rec, ticks } = make();
    await expect(rec.start()).rejects.toThrow();
    expect(stream.tracks[0].stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ticks).toEqual([]);
  });

  it("ignores a second start while recording, so one cancel releases everything", async () => {
    const streams = [new FakeStream(), new FakeStream()];
    getUserMedia.mockImplementation(async () => streams.shift()!);
    const first = streams[0];
    const { rec, ticks } = make();
    await rec.start();
    await rec.start();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(recorders).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(ticks).toEqual([1, 2]);
    rec.cancel();
    expect(first.tracks[0].stopped).toBe(true);
  });

  it("ignores a second start while the permission prompt is open", async () => {
    let grant!: (s: FakeStream) => void;
    getUserMedia.mockReturnValue(new Promise((r) => (grant = r)));
    const { rec } = make();
    const a = rec.start();
    const b = rec.start();
    grant(stream);
    await Promise.all([a, b]);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(recorders).toHaveLength(1);
  });

  it("rejects stop when nothing was recorded, and releases the mic", async () => {
    knobs.dataSize = 0;
    const { rec } = make();
    await rec.start();
    await expect(rec.stop()).rejects.toThrow(/nothing was recorded/i);
    expect(stream.tracks[0].stopped).toBe(true);
  });

  it("does not call onAutoStop with an empty recording", async () => {
    knobs.dataSize = 0;
    const { rec, autoStops } = make(2);
    await rec.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(autoStops).toHaveLength(0);
    expect(stream.tracks[0].stopped).toBe(true);
  });

  it("treats a recorder error as the end: releases the mic and stops ticking", async () => {
    const { rec, ticks } = make();
    await rec.start();
    recorders[0].onerror?.();
    expect(stream.tracks[0].stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ticks).toEqual([]);
    await expect(rec.stop()).rejects.toThrow();
  });

  it("treats an unexpected stop (mic unplugged) as the end and hands over what was recorded", async () => {
    const { rec, autoStops, ticks } = make();
    await rec.start();
    await vi.advanceTimersByTimeAsync(2000);
    recorders[0].stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(stream.tracks[0].stopped).toBe(true);
    expect(autoStops).toHaveLength(1);
    expect(autoStops[0].durationSec).toBe(2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ticks).toEqual([1, 2]);
  });

  it("can record again after a recording ends", async () => {
    const { rec } = make();
    await rec.start();
    await rec.stop();
    stream = new FakeStream();
    getUserMedia.mockImplementation(async () => stream);
    await rec.start();
    expect(recorders).toHaveLength(2);
    expect((await rec.stop()).blob.size).toBe(100);
  });
});

describe("voice recorder failing on its own", () => {
  const makeWithErrors = (maxSec = 120) => {
    const errors: Error[] = [];
    const autoStops: VoiceNote[] = [];
    const rec = createVoiceRecorder({
      maxSec,
      onTick: () => {},
      onAutoStop: (n) => autoStops.push(n),
      onError: (e) => errors.push(e),
    });
    return { rec, errors, autoStops };
  };

  it("reports a recorder error through onError", async () => {
    const { rec, errors } = makeWithErrors();
    await rec.start();
    recorders[0].onerror?.();
    expect(errors).toHaveLength(1);
    expect(stream.tracks[0].stopped).toBe(true);
  });

  it("reports an automatic stop with no data through onError", async () => {
    knobs.dataSize = 0;
    const { rec, errors, autoStops } = makeWithErrors(2);
    await rec.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(errors).toHaveLength(1);
    expect(autoStops).toHaveLength(0);
  });

  it("does not call onError when a stop() caller gets the failure", async () => {
    knobs.dataSize = 0;
    const { rec, errors } = makeWithErrors();
    await rec.start();
    await expect(rec.stop()).rejects.toThrow();
    expect(errors).toHaveLength(0);
  });

  it("does not call onError after cancel", async () => {
    const { rec, errors } = makeWithErrors();
    await rec.start();
    rec.cancel();
    expect(errors).toHaveLength(0);
  });
});

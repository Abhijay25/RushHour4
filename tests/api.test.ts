import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp, type Deps } from "../src/server/app";
import { parseCheck } from "../src/server/gemini";

const goodCheck = {
  ok: true,
  junctionType: "4-way signalised",
  trafficVisible: true,
  cameraStable: true,
  problems: [],
};

function fakeDeps(): Deps & { objects: Map<string, unknown> } {
  const objects = new Map<string, unknown>();
  return {
    objects,
    storage: {
      createUploadUrl: vi.fn(async (path: string) => `https://upload/${path}`),
      createReadUrl: vi.fn(async (path: string) => `https://read/${path}`),
      exists: vi.fn(async (path: string) => objects.has(path)),
      writeJson: vi.fn(async (path: string, data: unknown) => void objects.set(path, data)),
      readJson: vi.fn(async (path: string) => (objects.has(path) ? objects.get(path) : null)) as Deps["storage"]["readJson"],
      createJson: vi.fn(async (p: string, d: unknown) => (objects.has(p) ? false : (objects.set(p, structuredClone(d)), true))),
      list: vi.fn(async (prefix: string) => [...objects.keys()].filter((k) => k.startsWith(prefix))),
      gsUri: (path: string) => `gs://bucket/${path}`,
    },
    gemini: { checkVideo: vi.fn(async () => goodCheck) },
    sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
  };
}

const video = { fileName: "jam.mp4", sizeBytes: 180 * 1024 ** 2, mimeType: "video/mp4", durationSec: 252 };

describe("POST /api/uploads", () => {
  let deps: ReturnType<typeof fakeDeps>;
  beforeEach(() => (deps = fakeDeps()));

  it("rejects a bad MIME type with 400 and the same message as the phone", async () => {
    const app = buildApp(deps);
    const res = await app.inject({ method: "POST", url: "/api/uploads", payload: { video: { ...video, mimeType: "image/png" } } });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("That's not a video. Pick an .mp4, .mov or .webm file.");
  });

  it("rejects a file over 1 GB with 400", async () => {
    const app = buildApp(deps);
    const res = await app.inject({ method: "POST", url: "/api/uploads", payload: { video: { ...video, sizeBytes: 2 * 1024 ** 3 } } });
    expect(res.statusCode).toBe(400);
  });

  it("returns an upload ID and resumable URLs under a private uploads/ path", async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: "POST",
      url: "/api/uploads",
      headers: { origin: "https://app.example" },
      payload: { video, voice: { mimeType: "audio/webm", sizeBytes: 5000 } },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.uploadId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.videoUploadUrl).toBe(`https://upload/uploads/${body.uploadId}/video.mp4`);
    expect(body.voiceUploadUrl).toBe(`https://upload/uploads/${body.uploadId}/voice.webm`);
    expect(deps.storage.createUploadUrl).toHaveBeenCalledWith(
      `uploads/${body.uploadId}/video.mp4`,
      "video/mp4",
      "https://app.example",
    );
  });
});

describe("POST /api/uploads/:id/complete", () => {
  let deps: ReturnType<typeof fakeDeps>;
  beforeEach(() => (deps = fakeDeps()));

  async function createUpload(app: ReturnType<typeof buildApp>, withVoice = false) {
    const res = await app.inject({
      method: "POST",
      url: "/api/uploads",
      payload: withVoice ? { video, voice: { mimeType: "audio/webm", sizeBytes: 5000 } } : { video },
    });
    return res.json().uploadId as string;
  }

  it("returns 404 for an unknown upload", async () => {
    const app = buildApp(deps);
    const res = await app.inject({ method: "POST", url: "/api/uploads/nope/complete", payload: { startSec: 0, endSec: 60 } });
    expect(res.statusCode).toBe(404);
  });

  it("returns 409 when the video is not in storage yet", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app);
    const res = await app.inject({ method: "POST", url: `/api/uploads/${id}/complete`, payload: { startSec: 0, endSec: 60 } });
    expect(res.statusCode).toBe(409);
    expect(deps.gemini.checkVideo).not.toHaveBeenCalled();
  });

  it("rejects a kept range over 10 minutes with 400", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    const res = await app.inject({ method: "POST", url: `/api/uploads/${id}/complete`, payload: { startSec: 0, endSec: 700 } });
    expect(res.statusCode).toBe(400);
  });

  it("passes the trim range, note, place and voice note to Gemini and returns its check", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app, true);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    deps.objects.set(`uploads/${id}/voice.webm`, "bytes");
    const res = await app.inject({
      method: "POST",
      url: `/api/uploads/${id}/complete`,
      payload: { startSec: 30, endSec: 210, note: "6-7pm weekdays", place: "Clementi Ave 3" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ uploadId: id, check: goodCheck });
    expect(deps.gemini.checkVideo).toHaveBeenCalledWith({
      videoUri: `gs://bucket/uploads/${id}/video.mp4`,
      videoMimeType: "video/mp4",
      startSec: 30,
      endSec: 210,
      note: "6-7pm weekdays",
      place: "Clementi Ave 3",
      voiceUri: `gs://bucket/uploads/${id}/voice.webm`,
      voiceMimeType: "audio/webm",
    });
  });

  it("saves a picked place's coordinates in check.json and gives Gemini its label", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    const place = { label: "Clementi MRT Station", postal: "129588", lat: 1.3151, lng: 103.7652 };
    const res = await app.inject({ method: "POST", url: `/api/uploads/${id}/complete`, payload: { startSec: 0, endSec: 60, place } });
    expect(res.statusCode).toBe(200);
    expect(deps.gemini.checkVideo).toHaveBeenCalledWith(expect.objectContaining({ place: "Clementi MRT Station" }));
    expect(deps.objects.get(`uploads/${id}/check.json`)).toMatchObject({ place: "Clementi MRT Station", postal: "129588", lat: 1.3151, lng: 103.7652 });
  });

  it("saves typed text without coordinates", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    await app.inject({ method: "POST", url: `/api/uploads/${id}/complete`, payload: { startSec: 0, endSec: 60, place: "near the MRT" } });
    const saved = deps.objects.get(`uploads/${id}/check.json`) as Record<string, unknown>;
    expect(saved.place).toBe("near the MRT");
    expect(saved).not.toHaveProperty("lat");
    expect(saved).not.toHaveProperty("postal");
  });

  it("rejects a picked place outside Singapore with 400 before asking Gemini", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    const res = await app.inject({
      method: "POST",
      url: `/api/uploads/${id}/complete`,
      payload: { startSec: 0, endSec: 60, place: { label: "Johor Bahru", lat: 1.49, lng: 103.76 } },
    });
    expect(res.statusCode).toBe(400);
    expect(deps.gemini.checkVideo).not.toHaveBeenCalled();
  });

  it("skips a voice note that was announced but never uploaded", async () => {
    const app = buildApp(deps);
    const id = await createUpload(app, true);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    await app.inject({ method: "POST", url: `/api/uploads/${id}/complete`, payload: { startSec: 0, endSec: 60 } });
    expect(deps.gemini.checkVideo).toHaveBeenCalledWith(expect.objectContaining({ voiceUri: undefined }));
  });

  it("returns a retryable 502 when Gemini fails, without crashing", async () => {
    deps.gemini.checkVideo = vi.fn(async () => {
      throw new Error("malformed");
    });
    const app = buildApp(deps);
    const id = await createUpload(app);
    deps.objects.set(`uploads/${id}/video.mp4`, "bytes");
    const res = await app.inject({ method: "POST", url: `/api/uploads/${id}/complete`, payload: { startSec: 0, endSec: 60 } });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ message: "Something went wrong on our side.", retryable: true });
  });
});

describe("POST /api/uploads/sample", () => {
  it("creates an upload that points at the sample video, ready to complete", async () => {
    const deps = fakeDeps();
    deps.objects.set("samples/junction.mp4", "bytes");
    const app = buildApp(deps);
    const res = await app.inject({ method: "POST", url: "/api/uploads/sample" });
    expect(res.statusCode).toBe(200);
    const { uploadId, durationSec } = res.json();
    expect(durationSec).toBe(180);
    const done = await app.inject({ method: "POST", url: `/api/uploads/${uploadId}/complete`, payload: { startSec: 0, endSec: 180 } });
    expect(done.statusCode).toBe(200);
    expect(deps.gemini.checkVideo).toHaveBeenCalledWith(
      expect.objectContaining({ videoUri: "gs://bucket/samples/junction.mp4" }),
    );
  });
});

describe("parseCheck (Gemini output)", () => {
  it("accepts well-formed JSON", () => {
    expect(parseCheck(JSON.stringify(goodCheck))).toEqual(goodCheck);
  });

  it("returns null for malformed JSON or missing fields", () => {
    expect(parseCheck("not json")).toBeNull();
    expect(parseCheck(JSON.stringify({ ok: true }))).toBeNull();
    expect(parseCheck(JSON.stringify({ ...goodCheck, problems: "none" }))).toBeNull();
  });
});

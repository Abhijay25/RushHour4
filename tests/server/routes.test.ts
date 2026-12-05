import { describe, expect, it, vi } from "vitest";
import { buildApp, type Deps } from "../../src/server/app";

function deps(): Deps {
  return {
    storage: {
      createUploadUrl: vi.fn(async () => "https://upload"),
      createReadUrl: vi.fn(async (path: string) => `https://read.example/${path}?sig=abc`),
      exists: vi.fn(async () => false),
      writeJson: vi.fn(async () => {}),
      readJson: vi.fn(async () => null) as Deps["storage"]["readJson"],
      createJson: vi.fn(async () => true),
      list: vi.fn(async () => []),
      gsUri: (path: string) => `gs://bucket/${path}`,
    },
    gemini: { checkVideo: vi.fn() },
    sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
  };
}

describe("GET /healthz", () => {
  it("returns 200 ok", async () => {
    const res = await buildApp(deps()).inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });
});

describe("GET /sample.mp4", () => {
  it("redirects to a short-lived read URL for the sample video, never cached", async () => {
    const d = deps();
    const res = await buildApp(d).inject({ method: "GET", url: "/sample.mp4" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://read.example/samples/junction.mp4?sig=abc");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(d.storage.createReadUrl).toHaveBeenCalledWith("samples/junction.mp4");
  });

  it("does not answer HEAD, since the signed URL only allows GET", async () => {
    const res = await buildApp(deps()).inject({ method: "HEAD", url: "/sample.mp4" });
    expect(res.statusCode).toBe(404);
  });

  it("returns 502 when the read URL cannot be made", async () => {
    const d = deps();
    d.storage.createReadUrl = vi.fn(async () => {
      throw new Error("no credentials");
    });
    const res = await buildApp(d).inject({ method: "GET", url: "/sample.mp4" });
    expect(res.statusCode).toBe(502);
  });
});

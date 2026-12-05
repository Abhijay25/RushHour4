import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/server/config";

const cloud = {
  GCP_PROJECT: "rushhour",
  GCS_BUCKET: "rushhour-uploads",
  GEMINI_MODEL: "gemini-x",
  SAMPLE_VIDEO_DURATION_SEC: "180",
};

describe("loadConfig", () => {
  it("reads a full cloud config and fills in the defaults", () => {
    expect(loadConfig(cloud)).toEqual({
      port: 8080,
      fakeCloud: false,
      project: "rushhour",
      location: "us-central1",
      bucket: "rushhour-uploads",
      geminiModel: "gemini-x",
      sampleVideo: { path: "samples/junction.mp4", mimeType: "video/mp4", durationSec: 180 },
    });
  });

  it("uses PORT, GCP_LOCATION and SAMPLE_VIDEO_PATH when given", () => {
    const c = loadConfig({ ...cloud, PORT: "3000", GCP_LOCATION: "asia-southeast1", SAMPLE_VIDEO_PATH: "samples/clip.mov" });
    expect(c.port).toBe(3000);
    expect(c.location).toBe("asia-southeast1");
    expect(c.sampleVideo).toEqual({ path: "samples/clip.mov", mimeType: "video/quicktime", durationSec: 180 });
  });

  it("fails with a clear message when GEMINI_MODEL is missing, even in fake mode", () => {
    const { GEMINI_MODEL: _, ...rest } = cloud;
    expect(() => loadConfig(rest)).toThrow(/GEMINI_MODEL/);
    expect(() => loadConfig({ FAKE_CLOUD: "1" })).toThrow(/GEMINI_MODEL/);
  });

  it("lists every missing cloud variable in one message", () => {
    expect(() => loadConfig({ GEMINI_MODEL: "gemini-x" })).toThrow(/GCP_PROJECT.*GCS_BUCKET.*SAMPLE_VIDEO_DURATION_SEC/);
  });

  it("treats blank values as missing", () => {
    expect(() => loadConfig({ ...cloud, GCS_BUCKET: "  " })).toThrow(/GCS_BUCKET/);
  });

  it("rejects a PORT or duration that is not a positive number", () => {
    expect(() => loadConfig({ ...cloud, PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ ...cloud, SAMPLE_VIDEO_DURATION_SEC: "0" })).toThrow(/SAMPLE_VIDEO_DURATION_SEC/);
  });

  it("rejects a sample video that is not mp4, mov or webm", () => {
    expect(() => loadConfig({ ...cloud, SAMPLE_VIDEO_PATH: "samples/clip.avi" })).toThrow(/SAMPLE_VIDEO_PATH/);
  });

  it("in fake mode needs only GEMINI_MODEL", () => {
    const c = loadConfig({ FAKE_CLOUD: "1", GEMINI_MODEL: "fake" });
    expect(c.fakeCloud).toBe(true);
    expect(c.sampleVideo.durationSec).toBe(180);
  });
});

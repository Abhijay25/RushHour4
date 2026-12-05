import { describe, expect, it } from "vitest";
import {
  checkVideoType,
  checkDuration,
  checkKeptRange,
  checkSize,
  checkVoice,
  LIMITS,
} from "../src/shared/validation";

describe("video type", () => {
  it.each(["video/mp4", "video/quicktime", "video/webm"])("accepts %s", (mime) => {
    expect(checkVideoType(mime)).toEqual({ ok: true });
  });

  it.each(["image/jpeg", "application/pdf", ""])("rejects %s with the not-a-video message", (mime) => {
    expect(checkVideoType(mime)).toEqual({
      ok: false,
      message: "That's not a video. Pick an .mp4, .mov or .webm file.",
    });
  });
});

describe("duration", () => {
  it("rejects under 30s", () => {
    expect(checkDuration(29.9)).toEqual({
      ok: false,
      message: "Too short to see the jam. Film at least 30 seconds.",
    });
  });

  it("accepts exactly 30s", () => {
    expect(checkDuration(30)).toEqual({ ok: true });
  });
});

describe("kept range", () => {
  it("accepts exactly 10 minutes", () => {
    expect(checkKeptRange(60, 660)).toEqual({ ok: true });
  });

  it("rejects over 10 minutes", () => {
    expect(checkKeptRange(0, 600.5)).toEqual({
      ok: false,
      message: "Keep up to 10 minutes. Drag the slider to the worst part.",
    });
  });

  it("rejects a kept range under 30s", () => {
    expect(checkKeptRange(10, 20).ok).toBe(false);
  });

  it("rejects an end before the start", () => {
    expect(checkKeptRange(50, 40).ok).toBe(false);
  });
});

describe("size", () => {
  it("accepts exactly 1 GB", () => {
    expect(checkSize(LIMITS.maxBytes)).toEqual({ ok: true });
  });

  it("rejects over 1 GB with the size in the message", () => {
    expect(checkSize(1.4 * 1024 ** 3)).toEqual({
      ok: false,
      message: "That file is too big (1.4 GB). Trim it on your phone, or film a shorter clip.",
    });
  });
});

describe("voice note", () => {
  it("accepts a short webm recording", () => {
    expect(checkVoice({ mimeType: "audio/webm;codecs=opus", sizeBytes: 300_000 })).toEqual({ ok: true });
  });

  it("accepts an mp4 recording (Safari)", () => {
    expect(checkVoice({ mimeType: "audio/mp4", sizeBytes: 300_000 })).toEqual({ ok: true });
  });

  it("rejects non-audio", () => {
    expect(checkVoice({ mimeType: "video/mp4", sizeBytes: 300_000 }).ok).toBe(false);
  });

  it("rejects over 20 MB", () => {
    expect(checkVoice({ mimeType: "audio/webm", sizeBytes: 21 * 1024 ** 2 }).ok).toBe(false);
  });
});

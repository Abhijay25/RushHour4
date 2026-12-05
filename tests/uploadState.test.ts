import { describe, expect, it } from "vitest";
import { initialState, reduce, type UploadState } from "../src/client/uploadState";

const video = { fileName: "jam.mp4", mimeType: "video/mp4", sizeBytes: 180 * 1024 ** 2 };
const goodCheck = {
  ok: true,
  junctionType: "4-way signalised",
  trafficVisible: true,
  cameraStable: true,
  problems: [],
};

function selected(durationSec = 252): UploadState {
  return reduce(initialState, { type: "select", video, durationSec });
}

function uploading(): UploadState {
  return reduce(selected(), { type: "startUpload" });
}

describe("selecting a file", () => {
  it("moves idle -> selected with the duration and the whole clip kept", () => {
    const s = selected(252);
    expect(s.status).toBe("selected");
    if (s.status !== "selected") return;
    expect(s.durationSec).toBe(252);
    expect(s.trim).toEqual({ startSec: 0, endSec: 252 });
  });

  it("caps the default kept range at 10 minutes", () => {
    const s = selected(900);
    if (s.status !== "selected") throw new Error(s.status);
    expect(s.trim).toEqual({ startSec: 0, endSec: 600 });
  });

  it("rejects a non-video locally with a reason", () => {
    const s = reduce(initialState, {
      type: "select",
      video: { ...video, mimeType: "image/jpeg" },
      durationSec: 0,
    });
    expect(s).toMatchObject({ status: "rejected", reason: "That's not a video. Pick an .mp4, .mov or .webm file." });
  });

  it("rejects a too-short clip locally", () => {
    const s = reduce(initialState, { type: "select", video, durationSec: 12 });
    expect(s.status).toBe("rejected");
  });
});

describe("context", () => {
  it("keeps the note, place and voice note on the selected state", () => {
    let s = selected();
    s = reduce(s, { type: "setNote", note: "every weekday 6-7pm" });
    s = reduce(s, { type: "setPlace", place: "Clementi Ave 3" });
    s = reduce(s, { type: "setVoice", voice: { mimeType: "audio/webm", sizeBytes: 1000, durationSec: 8 } });
    expect(s).toMatchObject({
      note: "every weekday 6-7pm",
      place: "Clementi Ave 3",
      voice: { durationSec: 8 },
    });
    s = reduce(s, { type: "setVoice", voice: undefined });
    expect(s).toMatchObject({ voice: undefined });
  });

  it("keeps a picked place's coordinates until the place is typed over", () => {
    let s = reduce(selected(), { type: "pickPlace", label: "Clementi MRT", postal: "129588", lat: 1.315, lng: 103.765 });
    expect(s).toMatchObject({ place: "Clementi MRT", placePin: { postal: "129588", lat: 1.315, lng: 103.765 } });
    s = reduce(s, { type: "startUpload" });
    expect(s).toMatchObject({ status: "uploading", placePin: { postal: "129588", lat: 1.315, lng: 103.765 } });
    s = reduce(s, { type: "uploadFailed", message: "x" });
    expect(s).toMatchObject({ status: "error", placePin: { postal: "129588", lat: 1.315, lng: 103.765 } });

    let typed = reduce(selected(), { type: "pickPlace", label: "Clementi MRT", postal: "129588", lat: 1.315, lng: 103.765 });
    typed = reduce(typed, { type: "setPlace", place: "Clementi MRT exit B" });
    expect(typed).toMatchObject({ place: "Clementi MRT exit B", placePin: undefined });
  });

  it("blocks upload when the kept range is invalid", () => {
    let s = selected();
    s = reduce(s, { type: "setTrim", startSec: 100, endSec: 110 });
    expect(s).toMatchObject({ status: "selected", trimError: expect.any(String) });
    expect(reduce(s, { type: "startUpload" }).status).toBe("selected");
  });
});

describe("uploading", () => {
  it("progress updates the percentage and never goes backwards", () => {
    let s = uploading();
    s = reduce(s, { type: "progress", percent: 40 });
    s = reduce(s, { type: "progress", percent: 25 });
    expect(s).toMatchObject({ status: "uploading", percent: 40 });
  });

  it("a network error moves to retrying, not error", () => {
    const s = reduce(uploading(), { type: "networkError" });
    expect(s).toMatchObject({ status: "uploading", retrying: true });
  });

  it("progress after a retry clears the retrying flag", () => {
    let s = reduce(uploading(), { type: "networkError" });
    s = reduce(s, { type: "progress", percent: 50 });
    expect(s).toMatchObject({ retrying: false, percent: 50 });
  });

  it("three failed retries move to error", () => {
    let s = uploading();
    for (let i = 0; i < 3; i++) s = reduce(s, { type: "networkError" });
    expect(s).toMatchObject({ status: "error", retryable: true, uploaded: false });
  });

  it("a server refusal moves straight to a retryable error with the server's message", () => {
    const s = reduce(uploading(), { type: "uploadFailed", message: "That voice note is too long." });
    expect(s).toMatchObject({ status: "error", message: "That voice note is too long.", retryable: true, uploaded: false });
    expect(reduce(s, { type: "retry" })).toMatchObject({ status: "selected", video });
  });

  it("upload done moves to checking", () => {
    const s = reduce(uploading(), { type: "uploaded", uploadId: "u1" });
    expect(s).toMatchObject({ status: "checking", uploadId: "u1" });
  });
});

describe("Gemini check", () => {
  function checking(): UploadState {
    return reduce(uploading(), { type: "uploaded", uploadId: "u1" });
  }

  it("a good check moves to ready", () => {
    expect(reduce(checking(), { type: "checked", check: goodCheck })).toMatchObject({
      status: "ready",
      check: goodCheck,
    });
  });

  it("a rejection moves to rejected with Gemini's reason, and upload anyway moves to ready", () => {
    const bad = { ...goodCheck, ok: false, cameraStable: false, problems: ["The camera moves a lot."] };
    let s = reduce(checking(), { type: "checked", check: bad });
    expect(s).toMatchObject({ status: "rejected", reason: "The camera moves a lot.", canOverride: true });
    s = reduce(s, { type: "uploadAnyway" });
    expect(s).toMatchObject({ status: "ready", uploadId: "u1" });
  });

  it("a failed check is retryable without re-uploading", () => {
    const s = reduce(checking(), { type: "checkFailed", message: "Something went wrong on our side." });
    expect(s).toMatchObject({ status: "error", retryable: true, uploaded: true, uploadId: "u1" });
    expect(reduce(s, { type: "retry" })).toMatchObject({ status: "checking", uploadId: "u1" });
  });
});

describe("cancel", () => {
  it.each([
    ["selected", () => selected()],
    ["uploading", () => uploading()],
    ["checking", () => reduce(uploading(), { type: "uploaded", uploadId: "u1" })],
  ])("returns to idle from %s", (_name, make) => {
    expect(reduce(make(), { type: "cancel" })).toEqual(initialState);
  });
});

describe("sample video", () => {
  const sampleVideo = { fileName: "sample.mp4", mimeType: "video/mp4", sizeBytes: 0 };
  const sample = () =>
    reduce(initialState, { type: "selectSample", uploadId: "s1", durationSec: 252, video: sampleVideo });

  it("lands on the selected screen with the sample loaded", () => {
    expect(sample()).toMatchObject({
      status: "selected",
      uploadId: "s1",
      video: sampleVideo,
      durationSec: 252,
      trim: { startSec: 0, endSec: 252 },
      note: "",
      place: "",
    });
  });

  it("starting the upload goes straight to checking, keeping the trim and note", () => {
    let s = reduce(sample(), { type: "setTrim", startSec: 30, endSec: 210 });
    s = reduce(s, { type: "setNote", note: "right turn backs up" });
    expect(reduce(s, { type: "startUpload" })).toMatchObject({
      status: "checking",
      uploadId: "s1",
      trim: { startSec: 30, endSec: 210 },
      note: "right turn backs up",
    });
  });

  it("a picked file has no uploadId, so it still uploads", () => {
    expect(reduce(selected(), { type: "startUpload" }).status).toBe("uploading");
  });
});

describe("Gemini rejection detail", () => {
  it("keeps every problem so each can be shown", () => {
    const bad = { ...goodCheck, ok: false, problems: ["Not a junction. Point at the crossing.", "The camera moves a lot."] };
    let s = reduce(uploading(), { type: "uploaded", uploadId: "u1" });
    s = reduce(s, { type: "checked", check: bad });
    expect(s).toMatchObject({ status: "rejected", check: bad });
  });
});

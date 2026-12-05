// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../src/client/App";
import type { UploadState } from "../../src/client/uploadState";

afterEach(cleanup);

const video = { fileName: "jam.mp4", mimeType: "video/mp4", sizeBytes: 180 * 1024 ** 2 };
const draft = { video, durationSec: 252, trim: { startSec: 30, endSec: 210 }, note: "", place: "" };
const check = { ok: true, junctionType: "4-way signalised", trafficVisible: true, cameraStable: true, problems: [] };

const title = () => screen.getByRole("heading", { level: 1 }).textContent;

describe("trim slider", () => {
  const start = () => screen.getByRole("slider", { name: "Start" });
  const end = () => screen.getByRole("slider", { name: "End" });

  it("moves 1 second per arrow key and 10 with Shift", () => {
    render(<App initial={{ status: "selected", ...draft }} />);
    fireEvent.keyDown(end(), { key: "ArrowLeft" });
    expect(end().getAttribute("aria-valuetext")).toBe("3 minutes 29 seconds");
    fireEvent.keyDown(start(), { key: "ArrowRight", shiftKey: true });
    expect(start().getAttribute("aria-valuetext")).toBe("0 minutes 40 seconds");
    expect(screen.getByText("0:40 to 3:29 · 2 min 49 s")).toBeTruthy();
  });

  it("keeps the handles at least 30 seconds apart", () => {
    render(<App initial={{ status: "selected", ...draft, trim: { startSec: 30, endSec: 65 } }} />);
    fireEvent.keyDown(start(), { key: "ArrowRight", shiftKey: true });
    expect(start().getAttribute("aria-valuetext")).toBe("0 minutes 35 seconds");
  });
});

describe("Upload button", () => {
  it("is disabled with the reason when more than 10 minutes are kept", () => {
    render(<App initial={{ status: "selected", ...draft, durationSec: 860, trim: { startSec: 0, endSec: 600 } }} />);
    const upload = screen.getByRole("button", { name: "Upload" });
    expect(upload.getAttribute("aria-disabled")).toBe("false");

    fireEvent.keyDown(screen.getByRole("slider", { name: "End" }), { key: "ArrowRight" });
    expect(upload.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Keep 10 minutes or less to upload.")).toBeTruthy();

    fireEvent.click(upload);
    expect(title()).toBe("Your clip");
  });
});

describe("rejected by the check", () => {
  it("Upload anyway goes to ready with the use-anyway note", () => {
    render(
      <App
        initial={{
          status: "rejected",
          reason: "The camera moves a lot. Rest the phone on the railing.",
          canOverride: true,
          uploadId: "u1",
          ...draft,
        }}
      />,
    );
    expect(screen.getByText("The camera moves a lot.")).toBeTruthy();
    expect(screen.getByText("Rest the phone on the railing.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Upload anyway" }));
    expect(title()).toBe("Clip checked");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Looks good");
    expect(screen.getByText("You chose to use this clip anyway. Results may be less accurate.")).toBeTruthy();
  });
});

describe("one screen per state", () => {
  const cases: [string, UploadState, string][] = [
    ["idle", { status: "idle" }, "RushHour4"],
    ["selected", { status: "selected", ...draft }, "Your clip"],
    ["uploading", { status: "uploading", percent: 62, retrying: false, failures: 0, ...draft }, "Uploading"],
    ["checking", { status: "checking", uploadId: "u1", ...draft }, "Checking"],
    ["ready", { status: "ready", uploadId: "u1", check, ...draft }, "Clip checked"],
    ["rejected locally", { status: "rejected", reason: "Too short to see the jam. Film at least 30 seconds.", canOverride: false }, "RushHour4"],
    ["rejected by the check", { status: "rejected", reason: "Not a junction.", canOverride: true, uploadId: "u1" }, "Clip checked"],
    ["error", { status: "error", message: "x", retryable: true, uploaded: true, uploadId: "u1" }, "Not finished"],
  ];

  it.each(cases)("%s", (_name, state, expected) => {
    render(<App initial={state} />);
    expect(title()).toBe(expected);
  });

  it("a local rejection shows its message on the start screen", () => {
    render(<App initial={{ status: "rejected", reason: "Too short to see the jam. Film at least 30 seconds.", canOverride: false }} />);
    expect(screen.getByRole("alert").textContent).toBe("Too short to see the jam. Film at least 30 seconds.");
  });
});

describe("upload progress", () => {
  it("a small clip near the end shows both amounts with one decimal", () => {
    const small = { ...video, sizeBytes: 9.94 * 1024 ** 2 };
    render(<App initial={{ status: "uploading", percent: 99, retrying: false, failures: 0, ...draft, video: small }} />);
    expect(screen.getByText("9.8 of 9.9 MB")).toBeTruthy();
  });
});

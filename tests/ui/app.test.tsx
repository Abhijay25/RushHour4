// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/client/App";

const video = { fileName: "jam.mp4", mimeType: "video/mp4", sizeBytes: 180 * 1024 ** 2 };
const draft = { video, durationSec: 252, trim: { startSec: 30, endSec: 210 }, note: "", place: "" };
const check = { ok: true, junctionType: "4-way signalised", trafficVisible: true, cameraStable: true, problems: [] };

const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

/** fetch that stays pending until the test answers it, so the test controls when the server replies. */
function pendingFetch() {
  const calls: { url: string; signal?: AbortSignal; reply: (body: unknown) => Promise<void> }[] = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve) => {
      calls.push({
        url,
        signal: init?.signal ?? undefined,
        reply: async (body) => {
          resolve(new Response(JSON.stringify(body), { status: 200 }));
          await act(async () => {
            await new Promise((r) => setTimeout(r, 0));
          });
        },
      });
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(cleanup);

describe("error screen", () => {
  it("when the video is saved, Try again checks it again without re-uploading", () => {
    const calls = pendingFetch();
    render(<App initial={{ status: "error", message: "x", retryable: true, uploaded: true, uploadId: "u1", ...draft }} />);
    expect(screen.getByText("Your video is saved, so you won't need to upload it again.")).toBeTruthy();
    click("Try again");
    expect(title()).toBe("Checking");
    expect(calls.map((c) => c.url)).toEqual(["/api/uploads/u1/complete"]);
  });

  it("when the upload didn't finish, Try again goes back to the clip", () => {
    const calls = pendingFetch();
    render(<App initial={{ status: "error", message: "x", retryable: true, uploaded: false, ...draft }} />);
    expect(screen.getByText("The upload didn't finish. Check your signal and try again.")).toBeTruthy();
    click("Try again");
    expect(title()).toBe("Your clip");
    expect(calls).toHaveLength(0);
  });
});

describe("cancelling a check", () => {
  it("aborts the request and ignores its late answer", async () => {
    const calls = pendingFetch();
    render(<App initial={{ status: "error", message: "x", retryable: true, uploaded: true, uploadId: "u1", ...draft }} />);
    click("Try again");
    click("Cancel");
    expect(title()).toBe("RushHour4");
    expect(calls[0].signal?.aborted).toBe(true);

    await calls[0].reply({ check });
    expect(title()).toBe("RushHour4");
  });

  it("ignores a late answer from the sample check after starting over", async () => {
    const calls = pendingFetch();
    render(<App initial={{ status: "selected", uploadId: "s1", ...draft }} />);
    click("Upload");
    expect(title()).toBe("Checking");
    click("Cancel");

    await calls[0].reply({ check });
    expect(title()).toBe("RushHour4");
  });
});

describe("sample video", () => {
  it("hides the voice note and says why", () => {
    render(<App initial={{ status: "selected", uploadId: "s1", ...draft }} />);
    expect(screen.queryByRole("button", { name: "Record a voice note" })).toBeNull();
    expect(screen.getByText("Voice notes work with your own video.")).toBeTruthy();
  });

  it("an own video still offers the voice note", () => {
    render(<App initial={{ status: "selected", ...draft }} />);
    expect(screen.queryByText("Voice notes work with your own video.")).toBeNull();
  });
});

describe("ready screen", () => {
  it("says what comes next and goes back to the start", () => {
    render(<App initial={{ status: "ready", uploadId: "u1", check, ...draft }} />);
    expect(screen.getByText("Next: Gemini explains why it jams. Coming soon.")).toBeTruthy();
    click("Check another video");
    expect(title()).toBe("RushHour4");
  });
});

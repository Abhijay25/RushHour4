// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/client/App";
import { DiagnosisScreen, isDiagnosis } from "../../src/client/ui/DiagnosisScreen";
import type { Diagnosis } from "../../src/shared/types";

const video = { fileName: "jam.mp4", mimeType: "video/mp4", sizeBytes: 180 * 1024 ** 2 };
const draft = { video, durationSec: 252, trim: { startSec: 30, endSec: 210 }, note: "", place: "" };
const check = { ok: true, junctionType: "4-way signalised", trafficVisible: true, cameraStable: true, problems: [] };

const diagnosis: Diagnosis = {
  summary: "Right turners spill out of a short pocket and block the straight lane.",
  causes: [
    {
      title: "Short right-turn pocket",
      explanation: "The pocket holds about 6 cars.",
      evidence: [
        { atSec: 83, what: "Queue reaches past the pocket" },
        { atSec: 140, what: "Straight cars wait on green" },
      ],
    },
  ],
  turnCounts: [{ approach: "Commonwealth Ave West eastbound", left: 12, straight: 80, right: 41, perMinutes: 3 }],
  signal: { cycleSec: 120, greenSec: { "Commonwealth Ave West eastbound": 40 } },
  confidence: "medium",
};

const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

/** fetch that stays pending until the test answers it, even after an abort unless rejectOnAbort is set. */
function pendingFetch({ rejectOnAbort = true } = {}) {
  const calls: { url: string; signal?: AbortSignal; reply: (status: number, body: unknown) => Promise<void> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      return new Promise<Response>((resolve, reject) => {
        if (rejectOnAbort) init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        calls.push({
          url,
          signal: init?.signal ?? undefined,
          reply: async (status, body) => {
            resolve(new Response(JSON.stringify(body), { status }));
            await act(async () => {
              await new Promise((r) => setTimeout(r, 0));
            });
          },
        });
      });
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderScreen = (onBack = vi.fn(), onStartOver = vi.fn()) =>
  render(
    <DiagnosisScreen uploadId="u1" videoSrc="/sample.mp4" startSec={30} clip={draft} onBack={onBack} onStartOver={onStartOver} />,
  );

describe("ready screen", () => {
  it("See why it jams opens the diagnosis, and Check another video starts over", () => {
    const calls = pendingFetch();
    render(<App initial={{ status: "ready", uploadId: "u1", check, ...draft }} />);
    expect(screen.queryByText(/Coming soon/)).toBeNull();
    click("See why it jams");
    expect(title()).toBe("Why it jams");
    expect(calls.map((c) => c.url)).toEqual(["/api/uploads/u1/diagnose"]);

    click("Check another video");
    expect(title()).toBe("RushHour4");
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it("Cancel on the diagnosis goes back to the ready screen and ignores the late answer", async () => {
    const calls = pendingFetch();
    render(<App initial={{ status: "ready", uploadId: "u1", check, ...draft }} />);
    click("See why it jams");
    click("Back");
    expect(title()).toBe("Clip checked");
    await calls[0].reply(200, diagnosis);
    expect(title()).toBe("Clip checked");
  });
});

describe("late answers", () => {
  it("an answer that still arrives after Cancel does not reach a reopened screen", async () => {
    const calls = pendingFetch({ rejectOnAbort: false });
    render(<App initial={{ status: "ready", uploadId: "u1", check, ...draft }} />);
    click("See why it jams");
    click("Back");
    click("See why it jams");
    expect(calls).toHaveLength(2);
    await calls[0].reply(200, { ...diagnosis, summary: "stale" });
    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.getByText("Gemini is watching the clip...")).toBeTruthy();
    await calls[1].reply(200, diagnosis);
    expect(screen.getByText(diagnosis.summary)).toBeTruthy();
  });

  it("an answer that still arrives after the screen closes changes nothing", async () => {
    const calls = pendingFetch({ rejectOnAbort: false });
    const { unmount } = renderScreen();
    unmount();
    await calls[0].reply(200, diagnosis);
    expect(screen.queryByText(diagnosis.summary)).toBeNull();
  });
});

describe("isDiagnosis", () => {
  it("accepts a full diagnosis", () => {
    expect(isDiagnosis(diagnosis)).toBe(true);
  });

  it.each([
    ["null evidence", { ...diagnosis, causes: [{ ...diagnosis.causes[0], evidence: [null] }] }],
    ["null count row", { ...diagnosis, turnCounts: [null] }],
    ["count as text", { ...diagnosis, turnCounts: [{ ...diagnosis.turnCounts[0], left: "12" }] }],
    ["green time as text", { ...diagnosis, signal: { greenSec: { a: "40" } } }],
  ])("rejects %s", (_name, value) => {
    expect(isDiagnosis(value)).toBe(false);
  });
});

describe("diagnosis screen", () => {
  it("shows the loading state, and says so when it takes longer than a minute", () => {
    vi.useFakeTimers();
    pendingFetch();
    renderScreen();
    expect(screen.getByText("Gemini is watching the clip...")).toBeTruthy();
    expect(screen.queryByText("Taking longer than usual.")).toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("Taking longer than usual.")).toBeTruthy();
  });

  it("shows the summary, causes, counts, signal and confidence", async () => {
    const calls = pendingFetch();
    renderScreen();
    await calls[0].reply(200, diagnosis);
    expect(screen.getByText(diagnosis.summary)).toBeTruthy();
    expect(screen.getByText("Medium confidence")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Short right-turn pocket" })).toBeTruthy();
    expect(screen.getByText("Queue reaches past the pocket")).toBeTruthy();
    expect(screen.getByText("1 cause")).toBeTruthy();
    expect(screen.getByText("Vehicles in 3 minutes")).toBeTruthy();
    const flow = screen.getByRole("group", { name: /Commonwealth Ave West eastbound/ });
    expect(flow.textContent).toContain("133");
    expect(screen.getByText("Left 12, straight 80, right 41")).toBeTruthy();
    expect(screen.getByText("Full cycle").previousSibling?.textContent).toBe("120 s");
    expect(screen.queryByText(/isn't sure/)).toBeNull();
  });

  it("a timestamp chip plays the clip from that second", async () => {
    const calls = pendingFetch();
    const { container } = renderScreen();
    await calls[0].reply(200, diagnosis);
    const player = container.querySelector("video")!;
    expect(player.getAttribute("src")).toBe("/sample.mp4");

    fireEvent.click(screen.getByRole("button", { name: /^Play from 1 minute 23 seconds/ }));
    expect(player.currentTime).toBe(83);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it("warns when Gemini isn't sure, and hides empty sections", async () => {
    const calls = pendingFetch();
    renderScreen();
    await calls[0].reply(200, { ...diagnosis, causes: [], signal: null, confidence: "low" });
    expect(screen.getByText("Gemini isn't sure about this one. Watch the clips before acting on it.")).toBeTruthy();
    expect(screen.getByText("No clear cause found in this clip.")).toBeTruthy();
    expect(screen.queryByText("Full cycle")).toBeNull();
    expect(screen.getByText("Vehicles in 3 minutes")).toBeTruthy();
  });

  it("shows an error with Try again, which asks again", async () => {
    const calls = pendingFetch();
    renderScreen();
    await calls[0].reply(502, { message: "Something went wrong on our side.", retryable: true });
    expect(screen.getByText("We couldn't finish the diagnosis. Your clip is still uploaded.")).toBeTruthy();
    click("Try again");
    expect(screen.getByText("Gemini is watching the clip...")).toBeTruthy();
    expect(calls).toHaveLength(2);
    await calls[1].reply(200, diagnosis);
    expect(screen.getByText(diagnosis.summary)).toBeTruthy();
  });

  it("shows an error, not a crash, for null evidence in a 200 answer", async () => {
    const calls = pendingFetch();
    renderScreen();
    await calls[0].reply(200, { ...diagnosis, causes: [{ ...diagnosis.causes[0], evidence: [null] }] });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("treats a malformed answer as a retryable error", async () => {
    const calls = pendingFetch();
    renderScreen();
    await calls[0].reply(200, { summary: "x" });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("offers only Check another video when the upload can't be diagnosed", async () => {
    const onStartOver = vi.fn();
    const calls = pendingFetch();
    renderScreen(vi.fn(), onStartOver);
    await calls[0].reply(409, { message: "The video hasn't been checked yet." });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    click("Check another video");
    expect(onStartOver).toHaveBeenCalled();
  });
});

describe("vehicle counts for screen readers", () => {
  it("say every turn with its count, zeros included, and hide the coloured bars", async () => {
    const calls = pendingFetch();
    renderScreen();
    await calls[0].reply(200, {
      ...diagnosis,
      turnCounts: [{ approach: "From the left of the frame", left: 0, straight: 31, right: 7, perMinutes: 0.5 }],
    });
    expect(screen.getByText("Vehicles in 30 seconds")).toBeTruthy();
    const flow = screen.getByRole("group", { name: "From the left of the frame" });
    expect(within(flow).getByText("Left 0, straight 31, right 7")).toBeTruthy();
    expect(flow.querySelector(".bars")?.getAttribute("aria-hidden")).toBe("true");
  });
});

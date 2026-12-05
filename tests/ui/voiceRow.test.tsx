// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceNote } from "../../src/client/device/voiceRecorder";

type Opts = { onTick: (s: number) => void; onAutoStop: (n: VoiceNote) => void; onError?: (e: Error) => void };

const made: { opts: Opts; start: ReturnType<typeof vi.fn>; finishStart: () => void }[] = [];

vi.mock("../../src/client/device/voiceRecorder", () => ({
  createVoiceRecorder: (opts: Opts) => {
    let finishStart = () => {};
    const start = vi.fn(() => new Promise<void>((r) => (finishStart = r)));
    const entry = { opts, start, finishStart: () => finishStart() };
    made.push(entry);
    return { start, stop: vi.fn(), cancel: vi.fn() };
  },
}));

const { VoiceRow } = await import("../../src/client/ui/VoiceRow");

beforeEach(() => {
  made.length = 0;
});
afterEach(cleanup);

const record = () => screen.getByRole("button", { name: "Record a voice note" });

async function recording(onSaved = vi.fn()) {
  render(<VoiceRow note={undefined} onSaved={onSaved} onDelete={() => {}} />);
  fireEvent.click(record());
  await act(async () => made[0].finishStart());
  expect(screen.getByText("Recording")).toBeTruthy();
  return onSaved;
}

describe("voice row", () => {
  it("ignores Record while the mic prompt is open, so only one recorder exists", async () => {
    render(<VoiceRow note={undefined} onSaved={() => {}} onDelete={() => {}} />);
    fireEvent.click(record());
    expect(record().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(record());
    fireEvent.click(record());
    expect(made).toHaveLength(1);
    expect(made[0].start).toHaveBeenCalledTimes(1);

    await act(async () => made[0].finishStart());
    expect(screen.getByText("Recording")).toBeTruthy();
  });

  it("goes back to idle with a message when the recorder fails on its own", async () => {
    const onSaved = await recording();
    act(() => made[0].opts.onError?.(new Error("Recording failed.")));
    expect(screen.queryByText("Recording")).toBeNull();
    expect(screen.getByText("The recording stopped. Try again, or type your note.")).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("can record again after a failure, and the message goes away", async () => {
    await recording();
    act(() => made[0].opts.onError?.(new Error("Nothing was recorded.")));
    fireEvent.click(record());
    expect(made).toHaveLength(2);
    expect(screen.queryByText("The recording stopped. Try again, or type your note.")).toBeNull();
  });
});

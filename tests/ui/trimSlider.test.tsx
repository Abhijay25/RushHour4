// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TrimSlider } from "../../src/client/ui/TrimSlider";
import { pickHandle } from "../../src/client/ui/trim";

afterEach(cleanup);

describe("pickHandle", () => {
  const trim = { startSec: 300, endSec: 330 };
  it("picks the nearer handle, Start to the left of the middle and End to the right", () => {
    expect(pickHandle(300, trim)).toBe("start");
    expect(pickHandle(250, trim)).toBe("start");
    expect(pickHandle(314, trim)).toBe("start");
    expect(pickHandle(316, trim)).toBe("end");
    expect(pickHandle(330, trim)).toBe("end");
    expect(pickHandle(600, trim)).toBe("end");
  });
});

// A 15 minute clip on a 390px phone: the track is 358px wide, so 30 seconds is about 12px.
const WIDTH = 358;
const DURATION = 900;

function Harness() {
  const [trim, setTrim] = useState({ startSec: 300, endSec: 330 });
  return <TrimSlider durationSec={DURATION} trim={trim} tooLong={false} onChange={setTrim} />;
}

function setup() {
  render(<Harness />);
  const track = screen.getByRole("group");
  track.getBoundingClientRect = () => ({ left: 0, width: WIDTH, top: 0, height: 56, right: WIDTH, bottom: 56, x: 0, y: 0, toJSON() {} });
  return track;
}
const x = (sec: number) => (sec / DURATION) * WIDTH;
const text = (name: string) => screen.getByRole("slider", { name }).getAttribute("aria-valuetext");

describe("dragging handles that sit at the minimum gap", () => {
  // The handles' 48px hit areas overlap here, and End is drawn on top, so the press lands on End's button.
  it("pressing the Start handle's centre drags Start", () => {
    const track = setup();
    fireEvent.pointerDown(screen.getByRole("slider", { name: "End" }), { clientX: x(300), pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: x(200), pointerId: 1 });
    fireEvent.pointerUp(track, { pointerId: 1 });
    expect(text("Start")).toBe("3 minutes 20 seconds");
    expect(text("End")).toBe("5 minutes 30 seconds");
  });

  it("pressing the End handle's centre drags End", () => {
    const track = setup();
    fireEvent.pointerDown(screen.getByRole("slider", { name: "End" }), { clientX: x(330), pointerId: 1 });
    fireEvent.pointerMove(track, { clientX: x(450), pointerId: 1 });
    fireEvent.pointerUp(track, { pointerId: 1 });
    expect(text("Start")).toBe("5 minutes 0 seconds");
    expect(text("End")).toBe("7 minutes 30 seconds");
  });
});

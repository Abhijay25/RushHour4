// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { locate, type Place } from "../../src/client/places";
import { PlaceField } from "../../src/client/ui/PlaceField";

const MRT: Place = { label: "Clementi MRT Station", postal: "129588", lat: 1.315, lng: 103.765 };
const MALL: Place = { label: "Clementi Avenue 3 / Commonwealth Avenue West", postal: "", lat: 1.3149, lng: 103.7642 };

/** Answers /api/places per query; a query mapped to a promise answers when the test resolves it. */
function server(answers: Record<string, Place[] | Promise<Place[]> | "fail">) {
  const fetch = vi.fn(async (url: string) => {
    const q = new URL(url, "http://x").searchParams.get("q") ?? "";
    const a = answers[q];
    if (a === "fail") return new Response(JSON.stringify({ message: "x", retryable: true }), { status: 502 });
    return new Response(JSON.stringify({ places: await (a ?? []) }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function Harness({ onPick = () => {} }: { onPick?: (p: Place) => void }) {
  const [value, setValue] = useState("");
  const [located, setLocated] = useState(false);
  return (
    <PlaceField
      value={value}
      located={located}
      onType={(t) => {
        setValue(t);
        setLocated(false);
      }}
      onPick={(p) => {
        setValue(p.label);
        setLocated(true);
        onPick(p);
      }}
    />
  );
}

const input = () => screen.getByRole("combobox") as HTMLInputElement;
const options = () => screen.queryAllByRole("option").map((o) => o.querySelector(".t")?.textContent);
const typeText = (t: string) => fireEvent.change(input(), { target: { value: t } });
const settle = async (ms = 250) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

function geolocation(impl: Geolocation["getCurrentPosition"]) {
  vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: vi.fn(impl) } });
}
const position = (latitude: number, longitude: number) => ({ coords: { latitude, longitude } }) as GeolocationPosition;
const geoError = (code: number) => ({ code, PERMISSION_DENIED: 1 }) as GeolocationPositionError;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("place suggestions", () => {
  it("asks once, 250 ms after the last keystroke, and only from 2 characters", async () => {
    const fetch = server({ clem: [MRT, MALL] });
    render(<Harness />);
    typeText("c");
    await settle(1000);
    expect(fetch).not.toHaveBeenCalled();

    typeText("cl");
    await settle(100);
    typeText("clem");
    await settle(249);
    expect(fetch).not.toHaveBeenCalled();
    await settle(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(options()).toEqual([MRT.label, MALL.label]);
    expect(input().getAttribute("aria-expanded")).toBe("true");
  });

  it("ignores an older query's answer that arrives after a newer one", async () => {
    let slow: (p: Place[]) => void = () => {};
    server({ clem: new Promise((r) => (slow = r)), clementi: [MALL] });
    render(<Harness />);
    typeText("clem");
    await settle();
    typeText("clementi");
    await settle();
    expect(options()).toEqual([MALL.label]);
    await act(async () => slow([MRT]));
    expect(options()).toEqual([MALL.label]);
  });

  it("shows no list and no error when the lookup fails, and keeps the typed text", async () => {
    server({ clem: "fail" });
    render(<Harness />);
    typeText("clem");
    await settle();
    expect(options()).toEqual([]);
    expect(input().value).toBe("clem");
    expect(document.querySelector(".place-status")?.textContent).toBe("Planners find your report by this place. Optional.");
  });

  it("picks with the pointer, fills the label and says the location was added", async () => {
    server({ clem: [MRT, MALL] });
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    typeText("clem");
    await settle();
    fireEvent.pointerDown(screen.getByText(MALL.label));
    expect(onPick).toHaveBeenCalledWith(MALL);
    expect(input().value).toBe(MALL.label);
    expect(options()).toEqual([]);
    expect(screen.getByText("Location added")).toBeTruthy();
  });

  it("moves with the arrow keys, picks with Enter and closes with Escape", async () => {
    server({ clem: [MRT, MALL] });
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    typeText("clem");
    await settle();
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(input().getAttribute("aria-activedescendant")).toBe("place-suggestion-1");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(MALL);

    typeText("clem");
    await settle();
    expect(options()).toHaveLength(2);
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(options()).toEqual([]);
  });

  it("closes on blur, and typing over a picked place removes 'Location added'", async () => {
    server({ clem: [MRT], cleme: [MRT] });
    render(<Harness />);
    typeText("clem");
    await settle();
    fireEvent.blur(input());
    expect(options()).toEqual([]);

    typeText("cleme");
    await settle();
    fireEvent.pointerDown(screen.getByText(MRT.label));
    expect(screen.getByText("Location added")).toBeTruthy();
    typeText(`${MRT.label} exit B`);
    expect(screen.queryByText("Location added")).toBeNull();
  });
});

describe("late answers", () => {
  it("clears the old options as soon as the text changes, so they can't be picked while the new search waits", async () => {
    let slow: (p: Place[]) => void = () => {};
    server({ clem: [MRT], clementi: new Promise((r) => (slow = r)) });
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    typeText("clem");
    await settle();
    expect(options()).toEqual([MRT.label]);
    typeText("clementi");
    expect(options()).toEqual([]);
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();
    await settle();
    await act(async () => slow([MALL]));
    expect(options()).toEqual([MALL.label]);
  });

  it.each([
    ["blur", () => fireEvent.blur(input())],
    ["Escape", () => fireEvent.keyDown(input(), { key: "Escape" })],
  ])("a search still waiting when the list is closed by %s doesn't reopen it", async (_l, closeList) => {
    let slow: (p: Place[]) => void = () => {};
    server({ clem: new Promise((r) => (slow = r)) });
    render(<Harness />);
    typeText("clem");
    await settle(100);
    closeList();
    await settle(500);
    await act(async () => slow([MRT]));
    expect(options()).toEqual([]);
  });

  it("a search already sent when the list is closed doesn't reopen it", async () => {
    let slow: (p: Place[]) => void = () => {};
    server({ clem: new Promise((r) => (slow = r)) });
    render(<Harness />);
    typeText("clem");
    await settle();
    fireEvent.keyDown(input(), { key: "Escape" });
    await act(async () => slow([MRT]));
    expect(options()).toEqual([]);
  });

  it("a location found after the commuter typed doesn't overwrite the typed place", async () => {
    let found: (p: GeolocationPosition) => void = () => {};
    geolocation((ok) => (found = ok));
    const onPick = vi.fn();
    server({});
    render(<Harness onPick={onPick} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    typeText("Clementi Ave 3");
    expect((screen.getByRole("button", { name: "Use my location" }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => found(position(1.315, 103.765)));
    expect(onPick).not.toHaveBeenCalled();
    expect(input().value).toBe("Clementi Ave 3");
    expect(screen.queryByText("Location added")).toBeNull();
  });

  it("a location found after the commuter picked a suggestion doesn't overwrite the pick", async () => {
    let found: (p: GeolocationPosition) => void = () => {};
    geolocation((ok) => (found = ok));
    server({ clem: [MRT] });
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    typeText("clem");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    typeText("cleme");
    server({ cleme: [MRT] });
    await settle();
    fireEvent.pointerDown(screen.getByText(MRT.label));
    await act(async () => found(position(1.33, 103.8)));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(input().value).toBe(MRT.label);
  });
});

describe("use my location", () => {
  it("fills 'My location' and says the location was added", async () => {
    geolocation((ok) => ok(position(1.315, 103.765)));
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use my location" })));
    expect(onPick).toHaveBeenCalledWith({ label: "My location", postal: "", lat: 1.315, lng: 103.765 });
    expect(screen.getByText("Location added")).toBeTruthy();
  });

  it("is disabled and reads 'Finding you...' while waiting", async () => {
    geolocation(() => {});
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    const button = screen.getByRole("button", { name: "Finding where you are..." }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("says location is off when permission is denied, and can be tried again", async () => {
    geolocation((_ok, fail) => fail?.(geoError(1)));
    render(<Harness />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Use my location" })));
    expect(screen.getByText("Location is off. Type the place instead.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Use my location" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("is hidden when the browser has no geolocation", () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: undefined });
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "Use my location" })).toBeNull();
  });
});

describe("locate", () => {
  const geo = (impl: Geolocation["getCurrentPosition"]) => ({ getCurrentPosition: impl }) as Geolocation;

  it("counts a position outside Singapore as failed", async () => {
    await expect(locate(geo((ok) => ok(position(40.7, -74))))).resolves.toEqual({ ok: false, reason: "failed" });
  });

  it("tells denied apart from a timeout", async () => {
    await expect(locate(geo((_ok, fail) => fail?.(geoError(1))))).resolves.toEqual({ ok: false, reason: "denied" });
    await expect(locate(geo((_ok, fail) => fail?.(geoError(3))))).resolves.toEqual({ ok: false, reason: "failed" });
  });
});

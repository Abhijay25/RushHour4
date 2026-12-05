import { describe, expect, it } from "vitest";
import { clock, keptLength, megabytes, moveHandle, spokenTime, transferred } from "../../src/client/ui/trim";

describe("moveHandle", () => {
  const trim = { startSec: 30, endSec: 210 };

  it("moves a handle to the given second", () => {
    expect(moveHandle(trim, "start", 40, 252)).toEqual({ startSec: 40, endSec: 210 });
    expect(moveHandle(trim, "end", 200, 252)).toEqual({ startSec: 30, endSec: 200 });
  });

  it("keeps the handles at least 30 seconds apart", () => {
    expect(moveHandle(trim, "start", 200, 252)).toEqual({ startSec: 180, endSec: 210 });
    expect(moveHandle(trim, "end", 40, 252)).toEqual({ startSec: 30, endSec: 60 });
  });

  it("stays inside the clip", () => {
    expect(moveHandle(trim, "start", -5, 252)).toEqual({ startSec: 0, endSec: 210 });
    expect(moveHandle(trim, "end", 999, 252)).toEqual({ startSec: 30, endSec: 252 });
  });

  it("rounds to whole seconds", () => {
    expect(moveHandle(trim, "start", 41.6, 252)).toEqual({ startSec: 42, endSec: 210 });
  });
});

describe("time formats", () => {
  it("shows a clock time", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(252)).toBe("4:12");
    expect(clock(860)).toBe("14:20");
  });

  it("speaks the time for screen readers", () => {
    expect(spokenTime(210)).toBe("3 minutes 30 seconds");
    expect(spokenTime(30)).toBe("0 minutes 30 seconds");
    expect(spokenTime(61)).toBe("1 minute 1 second");
  });
});

describe("size and length labels", () => {
  it("shows one decimal place under 10 MB, so small clips don't read 0 MB", () => {
    expect(megabytes(0.4 * 1024 ** 2)).toBe("0.4 MB");
    expect(megabytes(9.94 * 1024 ** 2)).toBe("9.9 MB");
    expect(megabytes(180 * 1024 ** 2)).toBe("180 MB");
  });

  it("says the kept length in plain words", () => {
    expect(keptLength(180)).toBe("3 min");
    expect(keptLength(169)).toBe("2 min 49 s");
    expect(keptLength(45)).toBe("45 s");
  });
});

describe("transferred", () => {
  it("uses the total's precision for both amounts and never shows more than the total", () => {
    expect(transferred(0.99 * 9.94 * 1024 ** 2, 9.94 * 1024 ** 2)).toBe("9.8 of 9.9 MB");
    expect(transferred(0.62 * 180 * 1024 ** 2, 180 * 1024 ** 2)).toBe("111 of 180 MB");
    expect(transferred(180 * 1024 ** 2, 180 * 1024 ** 2)).toBe("180 of 180 MB");
  });
});

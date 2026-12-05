import { describe, expect, it } from "vitest";
import type { AssignResult } from "../../src/sim/assign";
import { rankJams } from "../../src/sim/jams";
import { link, network } from "./helpers";

// 1000 m at 36 km/h: 100 s free-flow, 1000 vph capacity per lane.
const net = network([
  link("stub", "a", "b", { lengthM: 13 }),
  link("long", "b", "c", { lanes: 3 }),
  link("calm", "c", "d"),
  link("slow", "d", "e"),
]);
const result = (flows: Record<string, number>, timesSec: Record<string, number>, vc: Record<string, number>) =>
  ({ linkFlows: flows, linkTimesSec: timesSec, linkVc: vc }) as unknown as AssignResult;

describe("rankJams", () => {
  it("ranks links at least 90% full by vehicle-hours of delay, keeping how full each is", () => {
    const r = result(
      { stub: 500, long: 2700, calm: 400, slow: 950 },
      { stub: 4, long: 130, calm: 100, slow: 150 },
      { stub: 1.5, long: 0.9, calm: 0.4, slow: 0.95 },
    );
    // stub: 500 x (4 - 1.3) s = 0.375 h; long: 2700 x 30 s = 22.5 h; slow: 950 x 50 s = 13.2 h.
    const jams = rankJams(net, r);
    expect(jams.map((j) => j.link.id)).toEqual(["long", "slow", "stub"]);
    expect(jams[0].vc).toBe(0.9);
    expect(jams[0].delayVehHours).toBeCloseTo(22.5, 6);
    expect(jams[2].vc).toBe(1.5);
  });

  it("puts the fuller link first when delays are equal", () => {
    const r = result({ long: 1000, slow: 1000 }, { long: 136, slow: 136 }, { long: 0.95, slow: 1.2 });
    expect(rankJams(net, r).map((j) => j.link.id)).toEqual(["slow", "long"]);
  });

  it("breaks a delay tie on the unrounded fullness", () => {
    // 95.1% and 95.4% both show as 0.95; the fuller one comes first though it is listed second.
    const r = result({ long: 1000, slow: 1000 }, { long: 136, slow: 136 }, { long: 0.951, slow: 0.954 });
    const jams = rankJams(net, r);
    expect(jams.map((j) => j.link.id)).toEqual(["slow", "long"]);
    expect(jams.map((j) => j.vc)).toEqual([0.95, 0.95]);
  });

  it("counts a link as a jam when its fullness rounds to 90% or more", () => {
    const r = result({ long: 100, slow: 100, calm: 100 }, { long: 110, slow: 110, calm: 110 }, { long: 0.895, slow: 0.8949, calm: 0.9 });
    expect(rankJams(net, r).map((j) => j.link.id).sort()).toEqual(["calm", "long"]);
  });
});

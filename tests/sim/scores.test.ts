import { describe, expect, it } from "vitest";
import { assign } from "../../src/sim/assign";
import type { AssignResult } from "../../src/sim/assign";
import { applyChange } from "../../src/sim/changes";
import type { Change } from "../../src/sim/changes";
import { rank, score } from "../../src/sim/scores";
import type { Demand } from "../../src/sim/network";
import { link, network } from "./helpers";

function result(partial: Partial<AssignResult>): AssignResult {
  return {
    linkFlows: {},
    linkTimesSec: {},
    linkVc: {},
    odTimesSec: [],
    odPaths: [],
    unroutable: [],
    totalVehHours: 0,
    gap: 0,
    iterations: 1,
    ...partial,
  };
}

describe("score", () => {
  const net = network([link("a", "X", "Y"), link("b", "X", "Y"), link("c", "X", "Y"), link("d", "X", "Y")]);

  it("flags links that go from under 0.85 to over 0.90 v/c as new hotspots", () => {
    const before = result({ totalVehHours: 100, linkVc: { a: 0.5, b: 0.84, c: 0.95, d: 0.5 } });
    const after = result({ totalVehHours: 90, linkVc: { a: 0.91, b: 0.95, c: 0.99, d: 0.89 } });
    const s = score(before, after, net);
    expect(s.newHotspots).toEqual(["a", "b"]);
    expect(s.totalVehHoursChangePct).toBeCloseTo(-10, 6);
  });

  it("treats a link new in the changed network as empty before", () => {
    const withSplit = network([...net.links, link("split", "X", "Y")]);
    const s = score(result({ totalVehHours: 1 }), result({ totalVehHours: 1, linkVc: { split: 0.95 } }), withSplit);
    expect(s.newHotspots).toEqual(["split"]);
  });

  it("reports the five biggest trip pairs by vph, and the worst-off pair", () => {
    const od = (to: string, vph: number, timeSec: number) => ({ from: "X", to, vph, timeSec });
    const before = result({
      totalVehHours: 10,
      odTimesSec: [od("1", 100, 60), od("2", 600, 60), od("3", 500, 60), od("4", 400, 60), od("5", 300, 60), od("6", 200, 60)],
    });
    const after = result({
      totalVehHours: 10,
      odTimesSec: [od("1", 100, 200), od("2", 600, 50), od("3", 500, 70), od("4", 400, 60), od("5", 300, 65), od("6", 200, 61)],
    });
    const s = score(before, after, net);
    expect(s.topOdChanges).toEqual([
      { from: "X", to: "2", deltaSec: -10 },
      { from: "X", to: "3", deltaSec: 10 },
      { from: "X", to: "4", deltaSec: 0 },
      { from: "X", to: "5", deltaSec: 5 },
      { from: "X", to: "6", deltaSec: 1 },
    ]);
    expect(s.worstOd).toEqual({ from: "X", to: "1", deltaSec: 140 });
  });

  it("lists trip pairs that had a route before and lost it, but not ones that never had one", () => {
    const before = result({
      odTimesSec: [{ from: "X", to: "Z", vph: 50, timeSec: 60 }],
      unroutable: [{ from: "X", to: "W", vph: 10 }],
    });
    const after = result({
      unroutable: [
        { from: "X", to: "Z", vph: 50 },
        { from: "X", to: "W", vph: 10 },
      ],
    });
    expect(score(before, after, net).lostOds).toEqual([{ from: "X", to: "Z", vph: 50 }]);
  });

  it("scores a road closure from real assignments", () => {
    const roads = network([link("short", "A", "B"), link("long", "A", "B", { lengthM: 1200 })]);
    const demand: Demand = [{ from: "A", to: "B", vph: 1000 }];
    const before = assign(roads, demand);
    const closed = applyChange(roads, { type: "close_road", link: "short" });
    const s = score(before, assign(closed, demand), closed);
    expect(s.totalVehHoursChangePct).toBeGreaterThan(0);
    expect(s.newHotspots).toEqual(["long"]);
    expect(s.worstOd?.deltaSec).toBeGreaterThan(0);
  });
});

describe("rank", () => {
  const lostPair = [{ from: "X", to: "Z", vph: 50 }];
  const fix = (name: string, totalVehHoursChangePct: number, newHotspots: string[] = [], lostOds: typeof lostPair = []) => ({
    name,
    totalVehHoursChangePct,
    newHotspots,
    lostOds,
  });

  it("sorts by total change, biggest saving first", () => {
    expect(rank([fix("a", -1), fix("b", -12), fix("c", 3)]).map((r) => r.name)).toEqual(["b", "a", "c"]);
  });

  it("puts a hotspot fix below hotspot-free fixes within 5 points", () => {
    const ranked = rank([fix("hot", -18, ["x"]), fix("clean", -13), fix("small", -1)]);
    expect(ranked.map((r) => r.name)).toEqual(["clean", "hot", "small"]);
  });

  it("keeps a hotspot fix on top when it is more than 5 points better", () => {
    const ranked = rank([fix("clean", -12), fix("hot", -18, ["x"])]);
    expect(ranked.map((r) => r.name)).toEqual(["hot", "clean"]);
  });

  it("puts results that lose a trip pair's route below every result that keeps them", () => {
    const ranked = rank([fix("cut", -50, [], lostPair), fix("hot", 2, ["x"]), fix("clean", -1)]);
    expect(ranked.map((r) => r.name)).toEqual(["clean", "hot", "cut"]);
  });

  it("does not reward a closure that cuts off a trip pair over a route-preserving fix", () => {
    const roads = network([
      link("short", "A", "B"),
      link("long", "A", "B", { lengthM: 1200 }),
      link("ac", "A", "C"),
    ]);
    const demand: Demand = [
      { from: "A", to: "B", vph: 1000 },
      { from: "A", to: "C", vph: 1000 },
    ];
    const baseline = assign(roads, demand);
    const scenario = (name: string, change: Change) => {
      const changed = applyChange(roads, change);
      return { name, ...score(baseline, assign(changed, demand), changed) };
    };
    const cut = scenario("close ac", { type: "close_road", link: "ac" });
    const widen = scenario("widen short", { type: "add_lane", link: "short" });

    expect(cut.totalVehHoursChangePct).toBeLessThan(widen.totalVehHoursChangePct);
    expect(cut.lostOds).toEqual([{ from: "A", to: "C", vph: 1000 }]);
    expect(widen.lostOds).toEqual([]);
    expect(rank([cut, widen]).map((r) => r.name)).toEqual(["widen short", "close ac"]);
  });

  it("does not mutate its input", () => {
    const input = [fix("a", 1), fix("b", -1)];
    rank(input);
    expect(input.map((r) => r.name)).toEqual(["a", "b"]);
  });
});

import { describe, expect, it } from "vitest";
import { assign } from "../../src/sim/assign";
import type { Demand } from "../../src/sim/network";
import { selectLink } from "../../src/sim/whereItGoes";
import { grid, link, network } from "./helpers";

describe("selectLink", () => {
  it("says which trip pairs use a shared link and their share of it", () => {
    // Both pairs must cross the a-b link.
    const net = network([link("in1", "S1", "A"), link("in2", "S2", "A"), link("ab", "A", "B"), link("out1", "B", "E1"), link("out2", "B", "E2")]);
    const demand: Demand = [
      { from: "S1", to: "E1", vph: 300 },
      { from: "S2", to: "E2", vph: 100 },
      { from: "S1", to: "S2", vph: 50 },
    ];
    const result = assign(net, demand);
    expect(selectLink(net, demand, result, "ab")).toEqual([
      { from: "S1", to: "E1", vph: expect.closeTo(300, 6), share: expect.closeTo(0.75, 6) },
      { from: "S2", to: "E2", vph: expect.closeTo(100, 6), share: expect.closeTo(0.25, 6) },
    ]);
  });

  it("returns nothing for an unknown or unused link", () => {
    const net = network([link("ab", "A", "B"), link("cd", "C", "D")]);
    const demand: Demand = [{ from: "A", to: "B", vph: 100 }];
    const result = assign(net, demand);
    expect(selectLink(net, demand, result, "cd")).toEqual([]);
    expect(selectLink(net, demand, result, "zz")).toEqual([]);
  });

  it("gives shares that add up to 1 and flows that add up to the link's flow on a congested grid", () => {
    const net = grid(6);
    const demand: Demand = [];
    for (const from of net.entries) for (const to of net.exits) if (from !== to) demand.push({ from, to, vph: 60 });
    const result = assign(net, demand);
    const busiest = Object.entries(result.linkFlows).sort((a, b) => b[1] - a[1])[0][0];

    const pairs = selectLink(net, demand, result, busiest);
    expect(pairs.length).toBeGreaterThan(1);
    expect(pairs.reduce((sum, p) => sum + p.share, 0)).toBeCloseTo(1, 6);
    expect(pairs.reduce((sum, p) => sum + p.vph, 0)).toBeCloseTo(result.linkFlows[busiest], 3);
    expect(pairs.map((p) => p.vph)).toEqual([...pairs.map((p) => p.vph)].sort((a, b) => b - a));
  });
});

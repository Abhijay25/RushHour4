import { describe, expect, it, vi } from "vitest";
import { assign } from "../../src/sim/assign";
import type { Demand, Link, LinkId, Network, RoadNode } from "../../src/sim/network";
import { applyTurnCounts, calibrate, estimateDemand, speedsFromSegments, type AssignFn } from "../../src/sim/demand";

const node = (id: string, lat: number, lng: number): RoadNode => ({ id, lat, lng });
function road(id: string, from: RoadNode, to: RoadNode, extra: Partial<Link> = {}): Link {
  return {
    id, from: from.id, to: to.id, lengthM: 300, lanes: 2, freeSpeedKmh: 60, capacityPerLaneVph: 1800,
    geometry: [[from.lng, from.lat], [to.lng, to.lat]], ...extra,
  };
}

/**
 * A crossroads J with four arms that leave the box: west W and east E are two-way on Main Road (way 1),
 * north N is two-way on North Road (way 2) with 1 lane, south S is an exit-only one-way (way 3).
 */
const J = node("J", 1.315, 103.765);
const W = node("W", 1.315, 103.76);
const E = node("E", 1.315, 103.77);
const N = node("N", 1.32, 103.765);
const S = node("S", 1.31, 103.765);
const cross: Network = {
  nodes: [J, W, E, N, S],
  links: [
    road("W-J", W, J, { osmWayId: 1, name: "Main Road" }), road("J-W", J, W, { osmWayId: 1, name: "Main Road" }),
    road("E-J", E, J, { osmWayId: 1, name: "Main Road" }), road("J-E", J, E, { osmWayId: 1, name: "Main Road" }),
    road("N-J", N, J, { osmWayId: 2, lanes: 1 }), road("J-N", J, N, { osmWayId: 2, lanes: 1 }),
    road("J-S", J, S, { osmWayId: 3 }),
  ],
  bannedTurns: [],
  entries: ["E", "N", "W"],
  exits: ["E", "N", "S", "W"],
};
const rowsFrom = (d: Demand, from: string) => d.filter((r) => r.from === from);
const total = (d: Demand) => d.reduce((s, r) => s + r.vph, 0);

describe("estimateDemand", () => {
  it("gives an entry at free-flow speed no flow, and one at a jam speed its capacity", () => {
    const free = estimateDemand(cross, { speedsKmh: { "W-J": 60 }, hour: 12 });
    expect(total(rowsFrom(free, "W"))).toBe(0);
    const jam = estimateDemand(cross, { speedsKmh: { "W-J": 8 }, hour: 12 });
    expect(total(rowsFrom(jam, "W"))).toBeCloseTo(3600, 6);
  });

  it("takes flow from speed by Greenshields with a jam density of 150 per lane, capped at capacity", () => {
    // 45 km/h of 60: density 150 x (1 - 45/60) = 37.5 per lane, flow 45 x 37.5 = 1687.5 per lane, 2 lanes.
    const d = estimateDemand(cross, { speedsKmh: { "W-J": 45 }, hour: 12 });
    expect(total(rowsFrom(d, "W"))).toBeCloseTo(3375, 6);
    // 40 km/h of 60 on 1 lane: 40 x 50 = 2000, above the 1800 capacity.
    const capped = estimateDemand(cross, { speedsKmh: { "N-J": 40 }, hour: 12 });
    expect(total(rowsFrom(capped, "N"))).toBeCloseTo(1800, 6);
  });

  it("uses a typical peak share of capacity by road type when there is no speed, and half of it off peak", () => {
    const shares: [string | undefined, number][] = [
      ["motorway", 0.7], ["trunk", 0.6], ["primary", 0.33], ["secondary", 0.25], ["tertiary", 0.2],
      ["unclassified", 0.15], ["residential", 0.15], ["primary_link", 0.33], [undefined, 0.4],
    ];
    for (const [roadType, share] of shares) {
      // Only W enters, and the exits are wide enough to take all of it.
      const links = cross.links.map((l) => (l.id === "W-J" ? { ...l, roadType } : l.from === "J" ? { ...l, lanes: 10 } : l));
      const net = { ...cross, links, entries: ["W"] };
      for (const [hour, factor] of [[7, 1], [8, 1], [9, 0.5], [12, 0.5], [17, 1], [19, 1], [20, 0.5]]) {
        expect(total(rowsFrom(estimateDemand(net, { hour }), "W")), `${roadType} at ${hour}`).toBeCloseTo(3600 * share * factor, 6);
      }
    }
  });

  it("never sends traffic back out the road it came in on", () => {
    const d = estimateDemand(cross, { hour: 8 });
    expect(rowsFrom(d, "W").map((r) => r.to).sort()).toEqual(["E", "N", "S"]);
    for (const r of d) expect(r.to, `${r.from} -> ${r.to}`).not.toBe(r.from);
  });

  // An expressway through the box with two side streets: X enters, M carries on, L1 and L2 are local exits.
  const X = node("X", 1.315, 103.76);
  const M = node("M", 1.315, 103.77);
  const L1 = node("L1", 1.32, 103.765);
  const L2 = node("L2", 1.31, 103.765);
  const expressway = (entryType = "motorway"): Network => ({
    nodes: [X, J, M, L1, L2],
    links: [
      road("X-J", X, J, { name: "Expressway", roadType: entryType, capacityPerLaneVph: 2000 }),
      road("J-M", J, M, { name: "Expressway", roadType: "motorway", capacityPerLaneVph: 2000 }),
      road("J-L1", J, L1, { name: "Lane One", roadType: "residential", lanes: 1, capacityPerLaneVph: 1200 }),
      road("J-L2", J, L2, { name: "Lane Two", roadType: "residential", lanes: 1, capacityPerLaneVph: 1200 }),
    ],
    bannedTurns: [], entries: ["X"], exits: ["L1", "L2", "M"],
  });

  it("keeps most expressway traffic on the expressway, and spreads the rest by what each exit typically carries", () => {
    // 2800 in: 85% carries on to M (2380). M typically carries 2800, so 420 of it is left for other trips;
    // L1 and L2 typically carry 180 each. The other 420 splits 420 : 180 : 180.
    const vph = Object.fromEntries(estimateDemand(expressway(), { hour: 18 }).map((r) => [r.to, r.vph]));
    expect(vph.M).toBeCloseTo(2380 + (420 * 420) / 780, 6);
    expect(vph.L1).toBeCloseTo((420 * 180) / 780, 6);
    expect(vph.L2).toBeCloseTo(vph.L1, 6);
  });

  it("sends an entry that only leads to small streets no more than those streets typically carry", () => {
    // A secondary road (2 x 1800 x 0.25 = 900 at peak) whose only exits are two residential streets of 180.
    const net = expressway("secondary");
    const dead: Network = { ...net, links: net.links.filter((l) => l.id !== "J-M"), exits: ["L1", "L2"] };
    const d = estimateDemand(dead, { hour: 18 });
    expect(total(d)).toBeCloseTo(360, 6);
  });

  it("does not send traffic out the other carriageway of the road it came in on", () => {
    // A dual carriageway crossing the edge as two one-way ways a few metres apart, same name.
    const inn = node("in", 1.315, 103.76);
    const out = node("out", 1.31505, 103.76);
    const far = node("far", 1.315, 103.77);
    const net: Network = {
      nodes: [inn, out, far, J],
      links: [
        road("in-J", inn, J, { osmWayId: 10, name: "Dual Road" }), road("J-out", J, out, { osmWayId: 11, name: "Dual Road" }),
        road("J-far", J, far, { osmWayId: 12 }),
      ],
      bannedTurns: [], entries: ["in"], exits: ["far", "out"],
    };
    expect(estimateDemand(net, { hour: 8 }).map((r) => r.to)).toEqual(["far"]);
  });
});

/** Fake equilibrium: every trip uses one link per pair, time from the BPR formula on that link. */
const bprAssign: AssignFn = (net, demand) => {
  const flow: Record<LinkId, number> = {};
  for (const r of demand) {
    const l = net.links.find((x) => x.from === r.from && x.to === r.to)!;
    flow[l.id] = (flow[l.id] ?? 0) + r.vph;
  }
  const linkTimesSec: Record<LinkId, number> = {};
  for (const l of net.links) {
    const t0 = (l.lengthM / 1000 / l.freeSpeedKmh) * 3600;
    linkTimesSec[l.id] = t0 * (1 + 0.15 * ((flow[l.id] ?? 0) / (l.lanes * l.capacityPerLaneVph)) ** 4);
  }
  return { linkTimesSec };
};

describe("calibrate", () => {
  const A = node("A", 1.315, 103.76);
  const B = node("B", 1.315, 103.77);
  const C = node("C", 1.32, 103.76);
  const D = node("D", 1.32, 103.77);
  const net: Network = {
    nodes: [A, B, C, D],
    links: [road("A-B", A, B, { lengthM: 1000 }), road("C-D", C, D, { lengthM: 1000, lanes: 1 })],
    bannedTurns: [], entries: ["A", "C"], exits: ["B", "D"],
  };
  const demand: Demand = [{ from: "A", to: "B", vph: 3000 }, { from: "C", to: "D", vph: 1400 }];
  const speedAt = (scale: number) => {
    const times = bprAssign(net, demand.map((r) => ({ ...r, vph: r.vph * scale }))).linkTimesSec;
    return Object.fromEntries(net.links.map((l) => [l.id, (l.lengthM / times[l.id]) * 3.6]));
  };

  it("finds the scale that produced the observed speeds, and reports a full match", () => {
    const assign = vi.fn(bprAssign);
    const result = calibrate(net, demand, speedAt(1.37), assign);
    expect(result.scale).toBeCloseTo(1.37, 2);
    expect(result.matchPct).toBe(100);
    expect(assign).toHaveBeenCalled();
  });

  it("stays within 0.3 to 2.0", () => {
    expect(calibrate(net, demand, speedAt(3), bprAssign).scale).toBeCloseTo(2, 6);
    expect(calibrate(net, demand, speedAt(0.05), bprAssign).scale).toBeCloseTo(0.3, 6);
  });

  it("reports the share of observed links within 15% of the model's speed", () => {
    // C-D observed faster than its free speed, which no scale can reach; the ghost link is not in the model.
    const observed = { "A-B": speedAt(1)["A-B"], "C-D": 90, ghost: 20 };
    expect(calibrate(net, demand, observed, bprAssign)).toMatchObject({ matchPct: 50 });
  });

  it("returns scale 1 and no match without observed speeds", () => {
    const assign = vi.fn(bprAssign);
    expect(calibrate(net, demand, {}, assign)).toEqual({ scale: 1, matchPct: 0 });
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("applyTurnCounts", () => {
  it("scales the trips making each counted turn so they add up to the count, and leaves others alone", () => {
    const d = estimateDemand(cross, { hour: 8 });
    const counts = [{ from: "W-J", to: "J-E", vph: 500 }, { from: "N-J", to: "J-S", vph: 120 }];
    const after = applyTurnCounts(d, cross, "J", counts);
    const vph = (from: string, to: string) => after.find((r) => r.from === from && r.to === to)!.vph;
    expect(vph("W", "E")).toBeCloseTo(500, 6);
    expect(vph("N", "S")).toBeCloseTo(120, 6);
    expect(vph("W", "N")).toBeCloseTo(d.find((r) => r.from === "W" && r.to === "N")!.vph, 6);
    expect(after).toHaveLength(d.length);
  });

  it("leaves demand unchanged for a node no trip passes", () => {
    const d = estimateDemand(cross, { hour: 8 });
    expect(applyTurnCounts(d, cross, "nowhere", [{ from: "W-J", to: "J-E", vph: 1 }])).toEqual(d);
  });
});

describe("speedsFromSegments", () => {
  // Main Road eastbound and westbound between W and E; a segment's speed goes to the link it lies along.
  const along = (lat: number, lng1: number, lng2: number, speedKmh: number) => ({ lat1: lat, lng1, lat2: lat, lng2, speedKmh });
  const tenMetresNorth = 1.315 + 10 / 111_195;
  const fortyMetresNorth = 1.315 + 40 / 111_195;

  it("matches a segment to the nearest link going the same way within 30 m", () => {
    expect(speedsFromSegments(cross, [along(tenMetresNorth, 103.761, 103.763, 35)])).toEqual({ "W-J": 35 });
    expect(speedsFromSegments(cross, [along(tenMetresNorth, 103.763, 103.761, 22)])).toEqual({ "J-W": 22 });
  });

  it("ignores a segment more than 30 m away", () => {
    expect(speedsFromSegments(cross, [along(fortyMetresNorth, 103.761, 103.763, 35)])).toEqual({});
  });

  it("ignores a segment whose bearing is more than 30 degrees off", () => {
    // About 40 degrees north of east, centred on the road.
    const seg = { lat1: 1.315 - 0.0004, lng1: 103.7615, lat2: 1.315 + 0.0004, lng2: 103.7625, speedKmh: 30 };
    expect(speedsFromSegments(cross, [seg])).toEqual({});
    const gentle = { lat1: 1.315 - 0.0002, lng1: 103.7605, lat2: 1.315 + 0.0002, lng2: 103.7635, speedKmh: 30 };
    expect(speedsFromSegments(cross, [gentle])).toEqual({ "W-J": 30 });
  });

  it("averages several segments on one link", () => {
    expect(speedsFromSegments(cross, [along(1.315, 103.761, 103.762, 30), along(1.315, 103.762, 103.764, 50)])).toEqual({ "W-J": 40 });
  });
});

describe("estimateDemand exit budgets", () => {
  const far = (id: string, lat: number, lng: number) => node(id, lat, lng);
  const X1 = far("X1", 1.312, 103.76); const X2 = far("X2", 1.318, 103.76); const M = far("M", 1.315, 103.77);
  const Y = far("Y", 1.311, 103.761); const Z = far("Z", 1.311, 103.769);
  const motorway = (id: string, a: RoadNode, b: RoadNode, lanes: number) =>
    road(id, a, b, { name: "Expressway", roadType: "motorway", lanes, capacityPerLaneVph: 2000 });

  it("sends an observed entry's whole flow even when through traffic has used its exits' budgets", () => {
    // X1 to M only; 45 of 60 km/h on 2 lanes is 3375 vph, more than M's 2800 budget. Y to Z is unrelated
    // and has budget to spare.
    const net: Network = {
      nodes: [X1, J, M, Y, Z],
      links: [motorway("X1-J", X1, J, 2), motorway("J-M", J, M, 2), road("Y-Z", Y, Z, { roadType: "residential", lanes: 4, capacityPerLaneVph: 1200 })],
      bannedTurns: [], entries: ["X1", "Y"], exits: ["M", "Z"],
    };
    const d = estimateDemand(net, { hour: 18, speedsKmh: { "X1-J": 45 } });
    expect(total(rowsFrom(d, "X1"))).toBeCloseTo(3375, 6);
  });

  it("holds typical through traffic from converging entries to the exit's budget", () => {
    // Two 1-lane expressway entries (1400 each) merge into one 1-lane exit that typically takes 1400.
    const net: Network = {
      nodes: [X1, X2, J, M],
      links: [motorway("X1-J", X1, J, 1), motorway("X2-J", X2, J, 1), motorway("J-M", J, M, 1)],
      bannedTurns: [], entries: ["X1", "X2"], exits: ["M"],
    };
    const d = estimateDemand(net, { hour: 18 });
    expect(total(d)).toBeCloseTo(1400, 6);
    expect(total(rowsFrom(d, "X1"))).toBeCloseTo(700, 6);
  });

  it("holds a wide entry to a narrower exit of the same road", () => {
    const net: Network = {
      nodes: [X1, J, M],
      links: [motorway("X1-J", X1, J, 2), motorway("J-M", J, M, 1)],
      bannedTurns: [], entries: ["X1"], exits: ["M"],
    };
    expect(total(estimateDemand(net, { hour: 18 }))).toBeCloseTo(1400, 6);
  });

  it("sends through trips that do not fit the narrower exit to another exit with room", () => {
    // 2800 in; 85% (2380) asks for M, which takes 1400. The other 980 join the 420 rest, and Z has room
    // for all 1400 (10 residential lanes, budget 1800).
    const net: Network = {
      nodes: [X1, J, M, Z],
      links: [motorway("X1-J", X1, J, 2), motorway("J-M", J, M, 1), road("J-Z", J, Z, { roadType: "residential", lanes: 10, capacityPerLaneVph: 1200 })],
      bannedTurns: [], entries: ["X1"], exits: ["M", "Z"],
    };
    const d = estimateDemand(net, { hour: 18 });
    expect(total(d)).toBeCloseTo(2800, 6);
    expect(d.find((r) => r.to === "M")!.vph).toBeCloseTo(1400, 6);
  });

  it("holds unnamed side streets merging into one small exit to its budget", () => {
    // Two residential entries of 180 each, one residential exit that typically takes 180.
    const A = far("A", 1.312, 103.761); const B = far("B", 1.318, 103.761); const E2 = far("E2", 1.315, 103.769);
    const res = (id: string, a: RoadNode, b: RoadNode) => road(id, a, b, { roadType: "residential", lanes: 1, capacityPerLaneVph: 1200 });
    const net: Network = {
      nodes: [A, B, J, E2],
      links: [res("A-J", A, J), res("B-J", B, J), res("J-E2", J, E2)],
      bannedTurns: [], entries: ["A", "B"], exits: ["E2"],
    };
    const d = estimateDemand(net, { hour: 18 });
    expect(total(d)).toBeCloseTo(180, 6);
    expect(total(rowsFrom(d, "A"))).toBeCloseTo(90, 6);
  });

  // A and B enter (residential, 180 each); X and Y are exits (180 each). A may not turn towards Y.
  const A = far("A", 1.312, 103.761); const B = far("B", 1.318, 103.761);
  const XX = far("XX", 1.312, 103.769); const YY = far("YY", 1.318, 103.769);
  const res = (id: string, a: RoadNode, b: RoadNode) => road(id, a, b, { roadType: "residential", lanes: 1, capacityPerLaneVph: 1200 });
  const restricted = (entries: string[]): Network => ({
    nodes: [A, B, J, XX, YY],
    links: [res("A-J", A, J), res("B-J", B, J), res("J-XX", J, XX), res("J-YY", J, YY)],
    bannedTurns: [{ from: "A-J", to: "J-YY" }], entries, exits: ["XX", "YY"],
  });
  const exitTotals = (d: Demand) => Object.fromEntries(["XX", "YY"].map((to) => [to, d.filter((r) => r.to === to).reduce((s, r) => s + r.vph, 0)]));

  it("makes every typical trip that fits, moving another entry's trips aside when a turn ban needs it", () => {
    const d = estimateDemand(restricted(["A", "B"]), { hour: 18 });
    expect(total(d)).toBeCloseTo(360, 6);
    expect(total(rowsFrom(d, "A"))).toBeCloseTo(180, 6);
    expect(exitTotals(d).XX).toBeCloseTo(180, 6);
    expect(exitTotals(d).YY).toBeCloseTo(180, 6);
  });

  it("gives the same exit totals for observed trips whatever order the entries come in", () => {
    // 58.8 of 60 km/h on 1 lane: 58.8 x 150 x 0.02 = 176.4 vph at each entry; it all fits.
    const speedsKmh = { "A-J": 58.8, "B-J": 58.8 };
    const forward = exitTotals(estimateDemand(restricted(["A", "B"]), { hour: 18, speedsKmh }));
    const backward = exitTotals(estimateDemand(restricted(["B", "A"]), { hour: 18, speedsKmh }));
    expect(forward.XX).toBeCloseTo(backward.XX, 6);
    expect(forward.YY).toBeCloseTo(backward.YY, 6);
    expect(forward.XX).toBeLessThanOrEqual(180 + 1e-6);
    expect(forward.XX + forward.YY).toBeCloseTo(352.8, 6);
  });

  it("gives the same exit totals whichever of two reroutes comes first", () => {
    // A reaches only X (budget 180); B reaches X and Y, C reaches X and Z (budgets 360). 177.84 vph observed
    // at each entry, so all of it fits.
    const C = far("C", 1.315, 103.7605); const ZZ = far("ZZ", 1.3155, 103.7695);
    const wide = (id: string, a: RoadNode, b: RoadNode) => road(id, a, b, { roadType: "residential", lanes: 2, capacityPerLaneVph: 1200 });
    const net = (entries: string[]): Network => ({
      nodes: [A, B, C, J, XX, YY, ZZ],
      links: [res("A-J", A, J), res("B-J", B, J), res("C-J", C, J), res("J-XX", J, XX), wide("J-YY", J, YY), wide("J-ZZ", J, ZZ)],
      bannedTurns: [{ from: "A-J", to: "J-YY" }, { from: "A-J", to: "J-ZZ" }, { from: "B-J", to: "J-ZZ" }, { from: "C-J", to: "J-YY" }],
      entries, exits: ["XX", "YY", "ZZ"],
    });
    const speedsKmh = { "A-J": 58.8, "B-J": 58.8, "C-J": 58.8 };
    const totals = (d: Demand) => Object.fromEntries(["XX", "YY", "ZZ"].map((to) => [to, d.filter((r) => r.to === to).reduce((s, r) => s + r.vph, 0)]));
    const one = totals(estimateDemand(net(["A", "B", "C"]), { hour: 18, speedsKmh }));
    const other = totals(estimateDemand(net(["A", "C", "B"]), { hour: 18, speedsKmh }));
    for (const to of ["XX", "YY", "ZZ"]) expect(one[to], to).toBeCloseTo(other[to], 9);
    expect(one.XX + one.YY + one.ZZ).toBeCloseTo(3 * 176.4, 6);
  });

  it("keeps node ids with any characters intact", () => {
    const odd = far("a>b", 1.312, 103.761);
    const net: Network = {
      nodes: [odd, J, XX],
      links: [res("odd-J", odd, J), res("J-XX", J, XX)],
      bannedTurns: [], entries: ["a>b"], exits: ["XX"],
    };
    expect(estimateDemand(net, { hour: 18 })).toEqual([{ from: "a>b", to: "XX", vph: 180 }]);
  });

  it("copes with a same-name exit that observed traffic has filled, sending the rest where there is room", () => {
    // X1 is observed (3375) and fills M (budget 2800). R is a residential street also called Expressway,
    // so it asks M for no through trips; it and X1's other trips go to Z.
    const R = far("R", 1.318, 103.765);
    const net: Network = {
      nodes: [X1, R, J, M, Z],
      links: [
        motorway("X1-J", X1, J, 2), motorway("J-M", J, M, 2),
        road("R-J", R, J, { name: "Expressway", roadType: "residential", lanes: 1, capacityPerLaneVph: 1200 }),
        road("J-Z", J, Z, { roadType: "residential", lanes: 10, capacityPerLaneVph: 1200 }),
      ],
      bannedTurns: [], entries: ["R", "X1"], exits: ["M", "Z"],
    };
    const d = estimateDemand(net, { hour: 18, speedsKmh: { "X1-J": 45 } });
    for (const r of d) expect(Number.isFinite(r.vph), `${r.from} -> ${r.to}`).toBe(true);
    expect(total(rowsFrom(d, "X1"))).toBeCloseTo(3375, 6);
    expect(rowsFrom(d, "R")).toEqual([{ from: "R", to: "Z", vph: 180 }]);
  });

  it("sends trips to reachable exits by the room they have left, and none to an exit nobody reaches", () => {
    // C reaches only P; F reaches P and Q; U is a big exit nobody can reach. P takes two residential
    // roads (budget 360), Q one (180). C's 180 go to P; F's 180 split by room, 360 : 180.
    const C = far("C", 1.312, 103.761); const F = far("F", 1.318, 103.761); const P = far("P", 1.312, 103.769);
    const Q = far("Q", 1.318, 103.769); const V = far("V", 1.319, 103.762); const U = far("U", 1.319, 103.768);
    const res = (id: string, a: RoadNode, b: RoadNode) => road(id, a, b, { roadType: "residential", lanes: 1, capacityPerLaneVph: 1200 });
    const net: Network = {
      nodes: [C, F, J, P, Q, V, U],
      links: [res("C-P", C, P), res("F-J", F, J), res("J-P", J, P), res("J-Q", J, Q), motorway("V-U", V, U, 4)],
      bannedTurns: [], entries: ["C", "F"], exits: ["P", "Q", "U"],
    };
    const d = estimateDemand(net, { hour: 18 });
    const vph = (from: string, to: string) => d.find((r) => r.from === from && r.to === to)?.vph ?? 0;
    expect(vph("C", "P")).toBeCloseTo(180, 6);
    expect(vph("F", "P")).toBeCloseTo(120, 6);
    expect(vph("F", "Q")).toBeCloseTo(60, 6);
    expect(d.some((r) => r.to === "U")).toBe(false);
  });
});

describe("estimateDemand reachability", () => {
  it("sends no trips to an exit that cannot be reached, so the model routes all of it", () => {
    // Two separate one-way roads across the box.
    const a1 = node("a1", 1.312, 103.76); const a2 = node("a2", 1.312, 103.77);
    const b1 = node("b1", 1.318, 103.77); const b2 = node("b2", 1.318, 103.76);
    const net: Network = {
      nodes: [a1, a2, b1, b2],
      links: [road("a", a1, a2, { osmWayId: 1 }), road("b", b1, b2, { osmWayId: 2 })],
      bannedTurns: [], entries: ["a1", "b1"], exits: ["a2", "b2"],
    };
    const d = estimateDemand(net, { hour: 8 });
    expect(d.map((r) => `${r.from}>${r.to}`).sort()).toEqual(["a1>a2", "b1>b2"]);
    const result = assign(net, d);
    expect(result.unroutable).toEqual([]);
    expect(result.linkFlows.a).toBeCloseTo(1440, 6);
  });

  it("sends no trips to an exit only reachable through a banned turn", () => {
    const net: Network = { ...cross, bannedTurns: [{ from: "W-J", to: "J-N" }] };
    const fromW = rowsFrom(estimateDemand(net, { hour: 8 }), "W");
    expect(fromW.map((r) => r.to).sort()).toEqual(["E", "S"]);
    expect(total(fromW)).toBeCloseTo(1440, 6);
    expect(assign(net, estimateDemand(net, { hour: 8 })).unroutable).toEqual([]);
  });
});

describe("estimateDemand on a road with a low limit", () => {
  const slow: Network = { ...cross, links: cross.links.map((l) => (l.id === "W-J" ? { ...l, freeSpeedKmh: 30 } : l)) };
  it("uses Greenshields just above half the free speed and capacity just below it", () => {
    // 16 of 30: density 150 x (1 - 16/30) = 70 per lane, flow 16 x 70 = 1120 per lane, 2 lanes.
    expect(total(rowsFrom(estimateDemand(slow, { speedsKmh: { "W-J": 16 }, hour: 12 }), "W"))).toBeCloseTo(2240, 6);
    expect(total(rowsFrom(estimateDemand(slow, { speedsKmh: { "W-J": 14 }, hour: 12 }), "W"))).toBeCloseTo(3600, 6);
  });
});

describe("calibrate ties and the real model", () => {
  it("keeps scale 1 when every scale fits equally well", () => {
    const A = node("A", 1.315, 103.76);
    const B = node("B", 1.315, 103.77);
    const net: Network = { nodes: [A, B], links: [road("A-B", A, B, { lengthM: 1000 })], bannedTurns: [], entries: ["A"], exits: ["B"] };
    expect(calibrate(net, [], { "A-B": 60 }, (n, d) => assign(n, d))).toEqual({ scale: 1, matchPct: 100 });
  });

  it("finds a known scale with the real assignment on two competing routes", () => {
    const O = node("O", 1.315, 103.76); const M1 = node("M1", 1.318, 103.765); const M2 = node("M2", 1.312, 103.765);
    const D = node("D", 1.315, 103.77);
    const net: Network = {
      nodes: [O, M1, M2, D],
      links: [
        road("O-M1", O, M1, { lengthM: 600, lanes: 1 }), road("M1-D", M1, D, { lengthM: 600, lanes: 1 }),
        road("O-M2", O, M2, { lengthM: 800, lanes: 1 }), road("M2-D", M2, D, { lengthM: 800, lanes: 1 }),
      ],
      bannedTurns: [], entries: ["O"], exits: ["D"],
    };
    const demand: Demand = [{ from: "O", to: "D", vph: 2000 }];
    const times = assign(net, [{ from: "O", to: "D", vph: 2000 * 1.3 }]).linkTimesSec;
    const observed = Object.fromEntries(net.links.map((l) => [l.id, (l.lengthM / times[l.id]) * 3.6]));
    const result = calibrate(net, demand, observed, (n, d) => assign(n, d));
    expect(result.scale).toBeCloseTo(1.3, 1);
    expect(result.matchPct).toBe(100);
  });
});

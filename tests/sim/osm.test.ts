import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Network, NodeId } from "../../src/sim/network";
import type { BBox } from "../../src/sim/changes";
import { networkFromOverpass, type OverpassJson } from "../../src/sim/osm";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/overpass-small.json", import.meta.url), "utf8")) as OverpassJson;
const box: BBox = [103.76, 1.31, 103.77, 1.32];

const linksBetween = (net: Network, from: NodeId, to: NodeId) => net.links.filter((l) => l.from === from && l.to === to);
const link = (net: Network, from: NodeId, to: NodeId) => {
  const found = linksBetween(net, from, to);
  expect(found, `one link ${from} -> ${to}`).toHaveLength(1);
  return found[0];
};

/** A two-node way from (lat, lng) a to b, plus its nodes. */
function oneWay(tags: Record<string, string>, a = [1.315, 103.762], b = [1.315, 103.768]): OverpassJson {
  return {
    elements: [
      { type: "node", id: 1, lat: a[0], lon: a[1] },
      { type: "node", id: 2, lat: b[0], lon: b[1] },
      { type: "way", id: 9, nodes: [1, 2], tags },
    ],
  };
}

describe("networkFromOverpass on the small fixture", () => {
  const net = networkFromOverpass(fixture, box);
  const edge = net.entries[0];

  it("splits ways at shared nodes so junctions become nodes", () => {
    expect(net.nodes.map((n) => n.id).sort()).toEqual(["1", "10", "11", "20", "21", "30", edge].sort());
    expect(net.nodes.find((n) => n.id === "13")).toBeUndefined();
    expect(net.links).toHaveLength(12);
  });

  it("gives a two-way road a link each way, a one-way road one link, and reverses oneway=-1", () => {
    expect(linksBetween(net, "10", "1")).toHaveLength(1);
    expect(linksBetween(net, "1", "10")).toHaveLength(1);
    expect(linksBetween(net, "21", "30")).toHaveLength(1);
    expect(linksBetween(net, "30", "21")).toHaveLength(0);
    expect(linksBetween(net, "10", "30")).toHaveLength(1);
    expect(linksBetween(net, "30", "10")).toHaveLength(0);
  });

  it("splits lanes between directions, uses lanes:forward/backward, and defaults by type", () => {
    expect(link(net, "10", "1").lanes).toBe(2);
    expect(link(net, "1", "10").lanes).toBe(2);
    expect(link(net, "20", "1").lanes).toBe(2);
    expect(link(net, "1", "20").lanes).toBe(1);
    expect(link(net, "21", "30").lanes).toBe(1);
    expect(link(net, "11", edge).lanes).toBe(2);
  });

  it("takes speed from maxspeed, else the type default, and capacity per lane by type", () => {
    expect(link(net, "10", "1")).toMatchObject({ freeSpeedKmh: 60, capacityPerLaneVph: 1800, name: "Main Road", osmWayId: 101 });
    expect(link(net, "20", "1")).toMatchObject({ freeSpeedKmh: 50, capacityPerLaneVph: 1200 });
    expect(link(net, "21", "30")).toMatchObject({ freeSpeedKmh: 40, capacityPerLaneVph: 1200 });
    expect(link(net, "11", edge)).toMatchObject({ freeSpeedKmh: 50, capacityPerLaneVph: 1800 });
  });

  it("keeps the geometry as [lng, lat] in travel direction and the length in metres", () => {
    const east = link(net, "1", "11");
    expect(east.geometry).toEqual([[103.765, 1.315], [103.7678, 1.315], [103.768, 1.315]]);
    expect(east.lengthM).toBeGreaterThan(330);
    expect(east.lengthM).toBeLessThan(336);
    expect(link(net, "11", "1").geometry).toEqual([[103.768, 1.315], [103.7678, 1.315], [103.765, 1.315]]);
  });

  it("drops footways", () => {
    expect(net.links.some((l) => l.osmWayId === 106)).toBe(false);
  });

  it("marks signal nodes and nodes within 30 m of a signal on the same way, with green share on approaches", () => {
    const signalised = net.nodes.filter((n) => n.signalised).map((n) => n.id).sort();
    expect(signalised).toEqual(["1", "11"]);
    for (const l of net.links) {
      if (l.to === "1" || l.to === "11") expect(l.greenShare, l.id).toBe(0.45);
      else expect(l.greenShare, l.id).toBeUndefined();
    }
  });

  it("turns a no_right_turn relation into a banned turn", () => {
    expect(net.bannedTurns).toEqual([{ from: link(net, "20", "1").id, to: link(net, "1", "11").id }]);
  });

  it("clips a road at the box edge and makes the outside end an entry and an exit", () => {
    expect(net.entries).toEqual([edge]);
    expect(net.exits).toEqual([edge]);
    const node = net.nodes.find((n) => n.id === edge)!;
    expect(node.lat).toBeCloseTo(1.315, 9);
    expect(node.lng).toBeCloseTo(103.77, 9);
    expect(link(net, "11", edge).geometry).toEqual([[103.768, 1.315], [103.77, 1.315]]);
  });
});

describe("networkFromOverpass rules", () => {
  it("drops service, footway, cycleway, path, track and private roads", () => {
    for (const tags of <Record<string, string>[]>[
      { highway: "service" }, { highway: "footway" }, { highway: "cycleway" }, { highway: "path" }, { highway: "track" },
      { highway: "residential", access: "private" },
    ]) {
      expect(networkFromOverpass(oneWay(tags), box).links, JSON.stringify(tags)).toEqual([]);
    }
  });

  it("keeps _link roads", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary_link", oneway: "yes" }), box).links).toHaveLength(1);
  });

  it("uses default lanes and speeds per direction by type", () => {
    const expected: Record<string, [number, number, number]> = {
      motorway: [3, 90, 2000], trunk: [3, 70, 2000], primary: [2, 60, 1800], secondary: [2, 50, 1800],
      tertiary: [1, 50, 1200], residential: [1, 40, 1200],
    };
    for (const [highway, [lanes, speed, cap]] of Object.entries(expected)) {
      const l = networkFromOverpass(oneWay({ highway, oneway: "yes" }), box).links[0];
      expect([l.lanes, l.freeSpeedKmh, l.capacityPerLaneVph], highway).toEqual([lanes, speed, cap]);
    }
  });

  it("gives all lanes to a one-way road's one direction", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary", oneway: "yes", lanes: "3" }), box).links[0].lanes).toBe(3);
  });

  it("reads maxspeed in mph and ignores one it cannot read", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary", oneway: "yes", maxspeed: "30 mph" }), box).links[0].freeSpeedKmh).toBeCloseTo(48.28, 1);
    expect(networkFromOverpass(oneWay({ highway: "primary", oneway: "yes", maxspeed: "signals" }), box).links[0].freeSpeedKmh).toBe(60);
  });

  it("does not mark a junction more than 30 m from a signal", () => {
    const json: OverpassJson = {
      elements: [
        { type: "node", id: 1, lat: 1.315, lon: 103.762 },
        { type: "node", id: 2, lat: 1.315, lon: 103.7646, tags: { highway: "traffic_signals" } },
        { type: "node", id: 3, lat: 1.315, lon: 103.765 },
        { type: "way", id: 9, nodes: [1, 2, 3], tags: { highway: "primary", oneway: "yes" } },
      ],
    };
    const net = networkFromOverpass(json, box);
    expect(net.nodes.some((n) => n.signalised)).toBe(false);
    expect(net.links[0].greenShare).toBeUndefined();
  });

  it("ignores restrictions that are not no_*", () => {
    const json = structuredClone(fixture);
    const rel = json.elements.find((e) => e.type === "relation")!;
    rel.tags = { type: "restriction", restriction: "only_straight_on" };
    expect(networkFromOverpass(json, box).bannedTurns).toEqual([]);
  });

  it("makes a one-way road entering the box an entry only, and one leaving it an exit only", () => {
    const inbound = networkFromOverpass(oneWay({ highway: "primary", oneway: "yes" }, [1.315, 103.755], [1.315, 103.765]), box);
    expect(inbound.entries).toHaveLength(1);
    expect(inbound.exits).toEqual([]);
    expect(inbound.links[0].from).toBe(inbound.entries[0]);

    const outbound = networkFromOverpass(oneWay({ highway: "primary", oneway: "yes" }, [1.315, 103.765], [1.315, 103.775]), box);
    expect(outbound.entries).toEqual([]);
    expect(outbound.exits).toHaveLength(1);
    expect(outbound.links[0].to).toBe(outbound.exits[0]);
  });

  it("clips a road that crosses the whole box at both edges", () => {
    const net = networkFromOverpass(oneWay({ highway: "primary", oneway: "yes" }, [1.315, 103.75], [1.315, 103.78]), box);
    expect(net.links).toHaveLength(1);
    expect(net.links[0].geometry).toEqual([[103.76, 1.315], [103.77, 1.315]]);
    expect(net.entries).toEqual([net.links[0].from]);
    expect(net.exits).toEqual([net.links[0].to]);
  });

  it("drops a road entirely outside the box", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary" }, [1.33, 103.762], [1.33, 103.768]), box)).toEqual({
      nodes: [], links: [], bannedTurns: [], entries: [], exits: [],
    });
  });
});

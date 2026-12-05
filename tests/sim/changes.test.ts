import { describe, expect, it } from "vitest";
import { applyChange, validateChange } from "../../src/sim/changes";
import type { BBox, Change } from "../../src/sim/changes";
import type { Network } from "../../src/sim/network";
import { link, node } from "./helpers";

// About 111 m per 0.001 degree of latitude near the equator.
const bbox: BBox = [103.79, 1.29, 103.82, 1.32];

function sample(): Network {
  return {
    nodes: [
      node("A", 1.3, 103.8, true),
      node("B", 1.301, 103.8),
      node("C", 1.303, 103.8),
      node("FAR", 1.31, 103.8),
      node("OUT", 1.35, 103.8),
    ],
    links: [
      link("ab", "A", "B", { lanes: 2, greenShare: 0.4 }),
      link("ba", "B", "A", { lanes: 1 }),
      link("bc", "B", "C", { lanes: 3 }),
      link("cb", "C", "B", { lanes: 2 }),
      link("ca", "C", "A", { lanes: 2, greenShare: 0.5 }),
    ],
    bannedTurns: [{ from: "ab", to: "bc" }],
    entries: ["A"],
    exits: ["C"],
  };
}

const ok = { ok: true };
const rejected = (pattern: RegExp) => ({ ok: false, reason: expect.stringMatching(pattern) });
const byId = (net: Network, id: string) => net.links.find((l) => l.id === id);

describe("applyChange", () => {
  it("returns a new network and leaves the input unchanged", () => {
    const net = sample();
    const copy = structuredClone(net);
    const after = applyChange(net, { type: "add_lane", link: "ab" });
    expect(after).not.toBe(net);
    expect(net).toEqual(copy);
  });

  it("signal_green_share sets the approach's green share", () => {
    const net = sample();
    const change: Change = { type: "signal_green_share", link: "ca", share: 0.6 };
    expect(validateChange(net, change, bbox)).toEqual(ok);
    expect(byId(applyChange(net, change), "ca")?.greenShare).toBe(0.6);
  });

  it("add_lane and remove_lane change the lane count", () => {
    const net = sample();
    expect(byId(applyChange(net, { type: "add_lane", link: "ab" }), "ab")?.lanes).toBe(3);
    expect(byId(applyChange(net, { type: "remove_lane", link: "bc", count: 2 }), "bc")?.lanes).toBe(1);
  });

  it("ban_turn and allow_turn add and remove the movement", () => {
    const net = sample();
    expect(applyChange(net, { type: "ban_turn", from: "ca", to: "ab" }).bannedTurns).toEqual([
      { from: "ab", to: "bc" },
      { from: "ca", to: "ab" },
    ]);
    expect(applyChange(net, { type: "allow_turn", from: "ab", to: "bc" }).bannedTurns).toEqual([]);
  });

  it("split_road adds one link of straight-line distance x 1.3, 50 km/h, 1800 per lane", () => {
    const net = sample();
    const change: Change = { type: "split_road", from: "A", to: "C", lanes: 2 };
    expect(validateChange(net, change, bbox)).toEqual(ok);
    const after = applyChange(net, change);
    expect(after.links).toHaveLength(net.links.length + 1);
    const added = after.links[after.links.length - 1];
    expect(added).toMatchObject({ from: "A", to: "C", lanes: 2, freeSpeedKmh: 50, capacityPerLaneVph: 1800 });
    expect(added.lengthM).toBeCloseTo(333.6 * 1.3, 0);
    expect(added.geometry).toEqual([
      [103.8, 1.3],
      [103.8, 1.303],
    ]);
    expect(net.links.some((l) => l.id === added.id)).toBe(false);
  });

  it("close_road removes the whole link and the turns that use it", () => {
    const after = applyChange(sample(), { type: "close_road", link: "bc" });
    expect(byId(after, "bc")).toBeUndefined();
    expect(after.bannedTurns).toEqual([]);
  });

  it("close_road with lanes: 1 removes one lane", () => {
    expect(byId(applyChange(sample(), { type: "close_road", link: "bc", lanes: 1 }), "bc")?.lanes).toBe(2);
  });

  it("reverse_lane_peak moves one lane from the opposite direction", () => {
    const after = applyChange(sample(), { type: "reverse_lane_peak", link: "bc" });
    expect(byId(after, "bc")?.lanes).toBe(4);
    expect(byId(after, "cb")?.lanes).toBe(1);
  });
});

describe("validateChange", () => {
  const net = sample();

  it.each<[string, unknown]>([
    ["unknown type", { type: "build_flyover", link: "ab" }],
    ["missing type", { link: "ab" }],
    ["not an object", "add a lane"],
    ["null", null],
  ])("rejects %s", (_label, change) => {
    expect(validateChange(net, change, bbox)).toEqual(rejected(/type/i));
  });

  it.each<[string, string, RegExp]>([
    ["a type that is an object", '{"type":{"toString":null}}', /type/i],
    ["a link that is an object", '{"type":"add_lane","link":{"toString":null}}', /link/i],
    ["turn links that are objects", '{"type":"ban_turn","from":{"toString":null},"to":"ab"}', /link/i],
    ["split nodes that are objects", '{"type":"split_road","from":"A","to":{"toString":null},"lanes":1}', /node/i],
    ["a link that is an array", '{"type":"close_road","link":["ab"]}', /link/i],
  ])("rejects malformed JSON with %s, without throwing", (_label, json, reason) => {
    expect(validateChange(net, JSON.parse(json), bbox)).toEqual(rejected(reason));
  });

  it.each<[string, unknown, RegExp]>([
    ["unknown link", { type: "add_lane", link: "zz" }, /link/i],
    ["count not a whole number", { type: "add_lane", link: "ab", count: 1.5 }, /count/i],
    ["count zero", { type: "add_lane", link: "ab", count: 0 }, /count/i],
    ["removing the last lane", { type: "remove_lane", link: "ba" }, /lane/i],
    ["share below 0.1", { type: "signal_green_share", link: "ca", share: 0.05 }, /share/i],
    ["share above 0.8", { type: "signal_green_share", link: "ca", share: 0.9 }, /share/i],
    ["share not a number", { type: "signal_green_share", link: "ca", share: "0.5" }, /share/i],
    ["green share at a junction without lights", { type: "signal_green_share", link: "bc", share: 0.5 }, /signal/i],
    ["ban_turn on links that do not meet", { type: "ban_turn", from: "ab", to: "ca" }, /meet/i],
    ["ban_turn already banned", { type: "ban_turn", from: "ab", to: "bc" }, /already/i],
    ["ban_turn on a U-turn", { type: "ban_turn", from: "ab", to: "ba" }, /u-turn/i],
    ["allow_turn not banned", { type: "allow_turn", from: "ca", to: "ab" }, /not banned/i],
    ["split_road node outside the box", { type: "split_road", from: "A", to: "OUT", lanes: 1 }, /box/i],
    ["split_road too long", { type: "split_road", from: "A", to: "FAR", lanes: 1 }, /600/],
    ["split_road unknown node", { type: "split_road", from: "A", to: "NOPE", lanes: 1 }, /node/i],
    ["split_road same node", { type: "split_road", from: "A", to: "A", lanes: 1 }, /same/i],
    ["split_road bad lanes", { type: "split_road", from: "A", to: "C", lanes: -1 }, /lanes/i],
    ["close_road one lane of a one-lane road", { type: "close_road", link: "ba", lanes: 1 }, /lane/i],
    ["close_road lanes other than 1", { type: "close_road", link: "bc", lanes: 2 }, /lanes/i],
    ["reverse_lane_peak with a one-lane opposite", { type: "reverse_lane_peak", link: "ab" }, /opposite/i],
    ["reverse_lane_peak with no opposite", { type: "reverse_lane_peak", link: "ca" }, /opposite/i],
  ])("rejects %s", (_label, change, reason) => {
    expect(validateChange(net, change, bbox)).toEqual(rejected(reason));
  });

  it.each<Change>([
    { type: "add_lane", link: "ab" },
    { type: "remove_lane", link: "ab", count: 1 },
    { type: "ban_turn", from: "ca", to: "ab" },
    { type: "allow_turn", from: "ab", to: "bc" },
    { type: "close_road", link: "ab" },
    { type: "close_road", link: "ab", lanes: 1 },
    { type: "reverse_lane_peak", link: "ba" },
  ])("accepts $type", (change) => {
    expect(validateChange(net, change, bbox)).toEqual(ok);
  });
});

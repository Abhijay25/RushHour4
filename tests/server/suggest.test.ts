import { describe, expect, it, vi } from "vitest";

const generateContent = vi.fn();
vi.mock("@google/genai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@google/genai")>()),
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

import {
  buildRefinePrompt,
  buildSuggestPrompt,
  CHANGE_TYPES,
  parseRefinement,
  parseSuggestion,
  createSuggester,
  type BoxSummary,
} from "../../src/server/suggest";

const summary: BoxSummary = {
  jams: [{ linkId: "L-cwa-east", name: "Commonwealth Ave West", vc: 0.96, goesTo: [{ to: "N-clementi3", share: 0.6 }] }],
  nodes: [{ id: "N-junction", signalised: true }, { id: "N-clementi3", signalised: false }],
  links: [{ id: "L-cwa-east", from: "N-west", to: "N-junction", name: "Commonwealth Ave West", lanes: 3, vc: 0.96 }],
  uploads: [{ junctionType: "4-way signalised", usable: true, problems: [], note: "Jams after 6pm", place: "Clementi" }],
  residentNotes: ["No shade at the bus stop"],
};

describe("buildSuggestPrompt", () => {
  it("lists every change type on the menu", () => {
    const prompt = buildSuggestPrompt(summary);
    for (const type of CHANGE_TYPES) expect(prompt).toContain(type);
  });

  it("includes the node and link ids from the summary and the resident notes", () => {
    const prompt = buildSuggestPrompt(summary);
    expect(prompt).toContain("L-cwa-east");
    expect(prompt).toContain("N-junction");
    expect(prompt).toContain("N-clementi3");
    expect(prompt).toContain("No shade at the bus stop");
    expect(prompt).toContain("Jams after 6pm");
  });

  it("tells the model the rules: menu only, ids only, notTested, no impact numbers", () => {
    const prompt = buildSuggestPrompt(summary).toLowerCase();
    expect(prompt).toContain("only from the change menu");
    expect(prompt).toContain("only node and link ids");
    expect(prompt).toContain("singapore");
    expect(prompt).toContain("nottested");
    expect(prompt).toContain("never state an impact number");
  });
});

describe("buildRefinePrompt", () => {
  it("shows the ranked results and allows at most 2 changes", () => {
    const prompt = buildRefinePrompt(summary, [
      { id: "c1", title: "Extra lane", change: { type: "add_lane", link: "L-cwa-east", count: 1 }, totalVehHoursChangePct: -12, newHotspots: ["L-x"], lostTrips: 0 },
    ]);
    expect(prompt).toContain("Extra lane");
    expect(prompt).toContain("-12");
    expect(prompt).toContain("L-x");
    expect(prompt).toContain("at most 2");
    for (const type of CHANGE_TYPES) expect(prompt).toContain(type);
  });

  it("explains that lost trips make a saving unreal", () => {
    const prompt = buildRefinePrompt(summary, []);
    expect(prompt).toContain("lostTrips");
    expect(prompt).toContain("drop out of the total");
  });
});

describe("parseSuggestion", () => {
  it("parses a well-formed answer and keeps only the change fields the menu uses", () => {
    const parsed = parseSuggestion(
      JSON.stringify({
        diagnosis: "Right turners block the eastbound approach.",
        changes: [
          { title: "Longer right arrow", why: "Clears the queue", change: { type: "signal_green_share", link: "L-cwa-east", share: 0.6, from: null, extra: "x" } },
        ],
        notTested: [{ title: "Shelter", why: "Shade at the stop" }],
      }),
    );
    expect(parsed).toEqual({
      diagnosis: "Right turners block the eastbound approach.",
      changes: [{ title: "Longer right arrow", why: "Clears the queue", change: { type: "signal_green_share", link: "L-cwa-east", share: 0.6, from: null } }],
      notTested: [{ title: "Shelter", why: "Shade at the stop" }],
      dropped: [],
    });
  });

  it("returns null for text that is not JSON or lacks a diagnosis or changes list", () => {
    expect(parseSuggestion("not json")).toBeNull();
    expect(parseSuggestion("")).toBeNull();
    expect(parseSuggestion(JSON.stringify({ changes: [] }))).toBeNull();
    expect(parseSuggestion(JSON.stringify({ diagnosis: "x", changes: "none" }))).toBeNull();
    expect(parseSuggestion("[]")).toBeNull();
  });

  it("drops change items without a title, and skips malformed notTested items", () => {
    const parsed = parseSuggestion(
      JSON.stringify({
        diagnosis: "d",
        changes: [{ why: "no title", change: { type: "add_lane" } }, "junk"],
        notTested: [{ title: 3 }, { title: "Lighting", why: "Dark at night" }],
      }),
    );
    expect(parsed?.changes).toEqual([]);
    expect(parsed?.dropped).toEqual([
      { title: "Untitled change", reason: "The suggestion had no title." },
      { title: "Untitled change", reason: "The suggestion had no title." },
    ]);
    expect(parsed?.notTested).toEqual([{ title: "Lighting", why: "Dark at night" }]);
  });

  it("treats a missing notTested list as empty and a missing why as blank", () => {
    const parsed = parseSuggestion(JSON.stringify({ diagnosis: "d", changes: [{ title: "t", change: { type: "close_road", link: "L1" } }] }));
    expect(parsed?.notTested).toEqual([]);
    expect(parsed?.changes).toEqual([{ title: "t", why: "", change: { type: "close_road", link: "L1" } }]);
  });
});

describe("createSuggester", () => {
  it("does not put the model's text in the error when the answer is malformed", async () => {
    generateContent.mockResolvedValue({ text: "{ not json, echoing No shade at the bus stop" });
    const suggester = createSuggester({ project: "p", location: "l", model: "m" });
    const err = await suggester.suggest(summary).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("No shade");
    const refineErr = await suggester.refine(summary, []).catch((e: Error) => e);
    expect((refineErr as Error).message).not.toContain("No shade");
  });

  it("returns the parsed suggestion for a well-formed answer", async () => {
    generateContent.mockResolvedValue({ text: JSON.stringify({ diagnosis: "d", changes: [], notTested: [] }) });
    const suggester = createSuggester({ project: "p", location: "l", model: "m" });
    await expect(suggester.suggest(summary)).resolves.toEqual({ diagnosis: "d", changes: [], notTested: [], dropped: [] });
  });
});

describe("parseRefinement", () => {
  it("returns at most 2 changes", () => {
    const item = { title: "t", why: "w", change: { type: "add_lane", link: "L1", count: 1 } };
    expect(parseRefinement(JSON.stringify({ changes: [item, item, item] }))?.changes).toHaveLength(2);
  });

  it("returns null for malformed output", () => {
    expect(parseRefinement("{")).toBeNull();
    expect(parseRefinement(JSON.stringify({ changes: 1 }))).toBeNull();
  });
});

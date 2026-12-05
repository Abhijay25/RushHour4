import { GoogleGenAI, Type } from "@google/genai";
import type { JsonModel } from "./interactions";
import type { LinkId, NodeId } from "../sim/network";

export const CHANGE_TYPES = [
  "signal_green_share",
  "add_lane",
  "remove_lane",
  "ban_turn",
  "allow_turn",
  "split_road",
  "close_road",
  "reverse_lane_peak",
] as const;

const MENU = `Change menu (the "change" object; use exactly these fields):
- signal_green_share: { type, link, share } - more or less green time for the approach "link" into a junction with lights; share 0.1 to 0.8.
- add_lane: { type, link, count: 1 } - one more lane on "link".
- remove_lane: { type, link, count: 1 } - one lane fewer on "link".
- ban_turn: { type, from, to } - ban the movement from link "from" into link "to".
- allow_turn: { type, from, to } - allow the movement from link "from" into link "to".
- split_road: { type, from, to, lanes } - a new one-way road from node "from" to node "to" (both in the box, under 600 m apart in a straight line).
- close_road: { type, link } closes the link; { type, link, lanes: 1 } closes one lane of it.
- reverse_lane_peak: { type, link } - move one lane from the quiet direction to the busy direction "link" at peak.`;

export type BoxSummary = {
  jams: { linkId: LinkId; name: string | null; vc: number; goesTo: { to: NodeId; share: number }[] }[];
  nodes: { id: NodeId; signalised: boolean }[];
  links: { id: LinkId; from: NodeId; to: NodeId; name: string | null; lanes: number; vc: number }[];
  uploads: { junctionType: string; usable: boolean; problems: string[]; note: string; place: string }[];
  residentNotes: string[];
};

export type RawChange = { title: string; why: string; change: unknown };
export type NotTested = { title: string; why: string };
export type Dropped = { title: string; reason: string };
export type RawSuggestion = { diagnosis: string; changes: RawChange[]; notTested: NotTested[]; dropped: Dropped[] };

export type TestedSummary = {
  id: string;
  title: string;
  change: unknown;
  totalVehHoursChangePct: number;
  newHotspots: LinkId[];
  lostTrips: number;
};

export interface Suggester {
  suggest(summary: BoxSummary): Promise<RawSuggestion>;
  /** Up to 2 refined changes after seeing the ranked results; an empty list means nothing to refine. */
  refine(summary: BoxSummary, results: TestedSummary[]): Promise<RawChange[]>;
}

const RULES = `Rules:
- Pick changes only from the change menu below.
- Use only node and link ids that appear in the summary. Never invent an id.
- Keep changes small and realistic for Singapore roads.
- Put anything that cannot be tested in traffic terms (shelters, crossings, lighting, comfort) in notTested, never in changes.
- Never state an impact number (minutes, percentages, vehicles). Our traffic model computes every number.
- In titles, diagnosis and why, name junctions by the roads that meet there ("Commonwealth Ave West at Clementi Ave 3"), never by node or link ids. Ids go only inside change.`;

export function buildSuggestPrompt(summary: BoxSummary): string {
  return `You are helping a Singapore traffic planner understand why roads in a box on the map jam, and suggest small road changes.
Write a short diagnosis of the cause in plain words, then 3 to 6 changes, each with a short title and why it should help.

${RULES}

${MENU}

Summary of the box (JSON):
${JSON.stringify(summary, null, 1)}`;
}

export function buildRefinePrompt(summary: BoxSummary, results: TestedSummary[]): string {
  return `You suggested road changes for a box on a Singapore map, and our traffic model tested them.
Here are the results, best first. totalVehHoursChangePct is the change in total time all drivers spend in the box (negative is better).
newHotspots are links that were fine before and are near full after.
lostTrips is how many start-to-end trip pairs can no longer reach their exit after the change. Those drivers drop out of the total,
so a result with lostTrips above 0 has not really saved time, however negative its percentage. Do not build on it.
Propose at most 2 refined changes that could do better, for example a variant that avoids a new hotspot.
Return an empty changes list if nothing is worth refining.

${RULES}

${MENU}

Tested results (JSON):
${JSON.stringify(results, null, 1)}

Summary of the box (JSON):
${JSON.stringify(summary, null, 1)}`;
}

const CHANGE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    type: { type: Type.STRING, enum: [...CHANGE_TYPES] },
    link: { type: Type.STRING },
    from: { type: Type.STRING },
    to: { type: Type.STRING },
    share: { type: Type.NUMBER },
    count: { type: Type.INTEGER },
    lanes: { type: Type.INTEGER },
  },
  required: ["type"],
};

const CHANGE_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: { title: { type: Type.STRING }, why: { type: Type.STRING }, change: CHANGE_SCHEMA },
  required: ["title", "why", "change"],
};

const SUGGEST_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    diagnosis: { type: Type.STRING },
    changes: { type: Type.ARRAY, items: CHANGE_ITEM_SCHEMA },
    notTested: {
      type: Type.ARRAY,
      items: { type: Type.OBJECT, properties: { title: { type: Type.STRING }, why: { type: Type.STRING } }, required: ["title", "why"] },
    },
  },
  required: ["diagnosis", "changes", "notTested"],
};

const REFINE_SCHEMA = {
  type: Type.OBJECT,
  properties: { changes: { type: Type.ARRAY, items: CHANGE_ITEM_SCHEMA } },
  required: ["changes"],
};

const CHANGE_FIELDS = ["type", "link", "from", "to", "share", "count", "lanes"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** Keeps only the menu's fields, nulls included, so validateChange rejects what it would reject from anyone else. */
function pickChange(change: unknown): unknown {
  if (!isObject(change)) return change;
  const out: Record<string, unknown> = {};
  for (const k of CHANGE_FIELDS) if (change[k] !== undefined) out[k] = change[k];
  return out;
}

function parseChanges(items: unknown[]): { changes: RawChange[]; dropped: Dropped[] } {
  const changes: RawChange[] = [];
  const dropped: Dropped[] = [];
  for (const item of items) {
    if (!isObject(item) || typeof item.title !== "string" || !item.title.trim()) {
      dropped.push({ title: "Untitled change", reason: "The suggestion had no title." });
      continue;
    }
    changes.push({ title: item.title, why: typeof item.why === "string" ? item.why : "", change: pickChange(item.change) });
  }
  return { changes, dropped };
}

/** Null when the text is not the JSON we asked for. Bad items are dropped or skipped, never thrown. */
export function parseSuggestion(text: string): RawSuggestion | null {
  const v = parseJson(text);
  if (!v || typeof v.diagnosis !== "string" || !Array.isArray(v.changes)) return null;
  const { changes, dropped } = parseChanges(v.changes);
  const notTested = (Array.isArray(v.notTested) ? v.notTested : [])
    .filter((n): n is { title: string; why: string } => isObject(n) && typeof n.title === "string" && typeof n.why === "string")
    .map(({ title, why }) => ({ title, why }));
  return { diagnosis: v.diagnosis, changes, notTested, dropped };
}

export function parseRefinement(text: string): { changes: RawChange[] } | null {
  const v = parseJson(text);
  if (!v || !Array.isArray(v.changes)) return null;
  return { changes: parseChanges(v.changes).changes.slice(0, 2) };
}

export function createSuggester(opts: { project: string; location: string; model: string; call?: JsonModel }): Suggester {
  const ai = opts.call ? undefined : new GoogleGenAI({ vertexai: true, project: opts.project, location: opts.location });
  const ask = async (prompt: string, schema: object) => {
    if (opts.call) return opts.call([{ text: prompt }], schema, 0.2);
    const res = await ai!.models.generateContent({
      model: opts.model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2 },
    });
    return res.text ?? "";
  };
  return {
    async suggest(summary) {
      const text = await ask(buildSuggestPrompt(summary), SUGGEST_SCHEMA);
      const parsed = parseSuggestion(text);
      if (!parsed) throw new Error("Gemini returned malformed suggestions.");
      return parsed;
    },
    async refine(summary, results) {
      const text = await ask(buildRefinePrompt(summary, results), REFINE_SCHEMA);
      const parsed = parseRefinement(text);
      if (!parsed) throw new Error("Gemini returned malformed refinements.");
      return parsed.changes;
    },
  };
}

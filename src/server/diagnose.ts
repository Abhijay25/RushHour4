import { GoogleGenAI, Type } from "@google/genai";
import type { JsonModel } from "./interactions";
import type { FastifyInstance } from "fastify";
import type { Diagnosis, Evidence, JamCause, SignalTiming, TurnCount } from "../shared/types";
import type { CheckInput } from "./gemini";
import type { Storage } from "./storage";
import { checkKey, checkPath, diagnosisPath, type StoredCheck } from "./checks";
import { saveReport } from "./reports";

export { checkKey, diagnosisPath } from "./checks";

/** Asks Gemini why the junction jams. Resolves with the model's raw JSON text. */
export interface Diagnoser {
  diagnose(input: CheckInput): Promise<string>;
}

const PROMPT = `You are a traffic engineer watching a phone video of a road junction that jams every day.
Explain why it jams, so a city planner can act on it.

1. causes: the causes you can see, most important first. Look for: a lane blocked by turning vehicles,
   a turn pocket too short for its queue, buses pulling out of a stop, cars stopping to drop people off,
   vehicles blocking the junction box, and anything else you clearly see. For each cause give a short title,
   a plain explanation, and evidence: the moments in the video that show it, as seconds from the start
   of the full video (not from the start of the kept part), with what happens at that moment.
2. turnCounts: for each approach you can see, the vehicles turning left, going straight and turning right
   during the kept part, and perMinutes, the length of the kept part in minutes. Name approaches by road
   name and direction if you know them, otherwise by side ("from the left of the frame").
   Leave out an approach you cannot count.
3. signal: if traffic lights are visible, the cycle length and the green time per approach in seconds.
   Use null if there are no lights or you cannot time them. Leave out any timing you cannot see.
4. confidence: how sure you are of the causes, "low", "medium" or "high".

Only report what the video, the voice note or the commuter's note shows. If you cannot tell, say "unknown"
in the text or leave the value out. Never guess numbers.`;

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    causes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          explanation: { type: Type.STRING },
          evidence: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: { atSec: { type: Type.NUMBER }, what: { type: Type.STRING } },
              required: ["atSec", "what"],
            },
          },
        },
        required: ["title", "explanation", "evidence"],
      },
    },
    turnCounts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          approach: { type: Type.STRING },
          left: { type: Type.INTEGER },
          straight: { type: Type.INTEGER },
          right: { type: Type.INTEGER },
          perMinutes: { type: Type.NUMBER },
        },
        required: ["approach", "left", "straight", "right", "perMinutes"],
      },
    },
    // A response schema can't describe a map, so green times come back as a list.
    signal: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        cycleSec: { type: Type.NUMBER },
        green: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: { approach: { type: Type.STRING }, sec: { type: Type.NUMBER } },
            required: ["approach", "sec"],
          },
        },
      },
    },
    confidence: { type: Type.STRING, enum: ["low", "medium", "high"] },
  },
  required: ["summary", "causes", "turnCounts", "signal", "confidence"],
};

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

export function buildDiagnoseParts(input: CheckInput): object[] {
  const parts: object[] = [
    {
      fileData: { fileUri: input.videoUri, mimeType: input.videoMimeType },
      videoMetadata: { startOffset: `${input.startSec}s`, endOffset: `${input.endSec}s`, fps: 1 },
    },
  ];
  if (input.voiceUri) {
    parts.push({ fileData: { fileUri: input.voiceUri, mimeType: input.voiceMimeType } });
    parts.push({ text: "The audio above is the commuter's voice note about this junction." });
  }
  const context = [
    `Kept part of the video: ${clock(input.startSec)} to ${clock(input.endSec)}.`,
    input.place && `Place given by the commuter: ${input.place}`,
    input.note && `Commuter's note: ${input.note}`,
  ].filter(Boolean).join("\n");
  parts.push({ text: `${PROMPT}\n\n${context}` });
  return parts;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isWhole = (v: unknown): v is number => isCount(v) && Number.isInteger(v);
const isText = (v: unknown): v is string => typeof v === "string";

/** Maps every item, or returns null if the value isn't a list or any item is invalid. */
function listOf<T>(v: unknown, item: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.map(item);
  return out.every((x) => x !== null) ? (out as T[]) : null;
}

const toEvidence = (v: unknown): Evidence | null =>
  isObj(v) && isCount(v.atSec) && isText(v.what) ? { atSec: v.atSec, what: v.what } : null;

function toCause(v: unknown): JamCause | null {
  if (!isObj(v) || !isText(v.title) || !isText(v.explanation)) return null;
  const evidence = listOf(v.evidence, toEvidence);
  return evidence && { title: v.title, explanation: v.explanation, evidence };
}

function toTurnCount(v: unknown): TurnCount | null {
  if (!isObj(v) || !isText(v.approach)) return null;
  const { left, straight, right, perMinutes } = v;
  if (!isWhole(left) || !isWhole(straight) || !isWhole(right) || !isCount(perMinutes)) return null;
  return { approach: v.approach, left, straight, right, perMinutes };
}

/** undefined means malformed; null means no signal seen. */
function toSignal(v: unknown): SignalTiming | null | undefined {
  if (v === null || v === undefined) return null;
  if (!isObj(v)) return undefined;
  const signal: SignalTiming = {};
  if (v.cycleSec !== undefined && v.cycleSec !== null) {
    if (!isCount(v.cycleSec)) return undefined;
    signal.cycleSec = v.cycleSec;
  }
  if (v.green !== undefined && v.green !== null) {
    const green = listOf(v.green, (g) => (isObj(g) && isText(g.approach) && isCount(g.sec) ? [g.approach, g.sec] as const : null));
    if (!green) return undefined;
    if (green.length) signal.greenSec = Object.fromEntries(green);
  }
  return signal;
}

const CONFIDENCE = ["low", "medium", "high"] as const;

/** Validates Gemini's JSON. Returns null if it is malformed or incomplete. */
export function parseDiagnosis(text: string): Diagnosis | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(v) || !isText(v.summary)) return null;
  const causes = listOf(v.causes, toCause);
  const turnCounts = listOf(v.turnCounts, toTurnCount);
  const signal = toSignal(v.signal);
  const confidence = CONFIDENCE.find((c) => c === v.confidence);
  if (!causes || !turnCounts || signal === undefined || !confidence) return null;
  return { summary: v.summary, causes, turnCounts, signal, confidence };
}

/** Seconds of slack for moments Gemini places on the edge of the kept part. */
const EDGE_SEC = 1;

/** Drops evidence outside the kept part, since the player would seek to footage Gemini never saw. */
export function keepInTrim(d: Diagnosis, startSec: number, endSec: number): Diagnosis {
  const inside = (e: Evidence) => e.atSec >= startSec - EDGE_SEC && e.atSec <= endSec + EDGE_SEC;
  return { ...d, causes: d.causes.map((c) => ({ ...c, evidence: c.evidence.filter(inside) })) };
}

export function createDiagnoser(opts: { project: string; location: string; model: string; call?: JsonModel }): Diagnoser {
  if (opts.call) {
    const call = opts.call;
    return { diagnose: (input) => call(buildDiagnoseParts(input), SCHEMA, 0) };
  }
  const ai = new GoogleGenAI({ vertexai: true, project: opts.project, location: opts.location });
  return {
    async diagnose(input) {
      const res = await ai.models.generateContent({
        model: opts.model,
        contents: [{ role: "user", parts: buildDiagnoseParts(input) }],
        config: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0 },
      });
      return res.text ?? "";
    },
  };
}

type StoredUpload = { videoPath: string; videoMimeType: string; voicePath?: string; voiceMimeType?: string };

/** A failure reason that is safe to log: SDK errors can carry the upstream body, which can echo the commuter's note. */
class DiagnoseFailure extends Error {}
const failureCode = (err: unknown) => (err instanceof DiagnoseFailure ? err.message : "gemini_call_failed");

const ID = /^[0-9a-f-]{36}$/;
const SERVER_ERROR = { message: "Something went wrong on our side.", retryable: true };

/**
 * POST /api/uploads/:id/diagnose. The first answer is saved with its check, so repeat calls cost nothing.
 * Requests for the same check on this instance share one Gemini call.
 */
export function registerDiagnose(app: FastifyInstance, deps: { storage: Storage; diagnoser: Diagnoser }) {
  const { storage, diagnoser } = deps;

  /** The diagnosis is the answer; a failed report save only means planners don't see it yet, so it is logged, not returned. */
  async function report(req: { log: FastifyInstance["log"] }, id: string, key: string, check: StoredCheck, diagnosis: Diagnosis) {
    try {
      await saveReport(storage, id, key, check, diagnosis);
    } catch (err) {
      req.log.error({ uploadId: id, errName: err instanceof Error ? err.name : typeof err }, "saving report failed");
    }
  }
  const inFlight = new Map<string, Promise<Diagnosis>>();

  async function run(id: string, key: string, meta: StoredUpload, check: StoredCheck): Promise<Diagnosis> {
    const hasVoice = meta.voicePath ? await storage.exists(meta.voicePath) : false;
    const text = await diagnoser.diagnose({
      videoUri: storage.gsUri(meta.videoPath),
      videoMimeType: meta.videoMimeType,
      startSec: check.startSec,
      endSec: check.endSec,
      ...(check.note ? { note: check.note } : {}),
      ...(check.place ? { place: check.place } : {}),
      ...(hasVoice ? { voiceUri: storage.gsUri(meta.voicePath!), voiceMimeType: meta.voiceMimeType } : {}),
    });
    const parsed = parseDiagnosis(text);
    // The model's text can repeat the commuter's note or voice note, so it stays out of the logs.
    if (!parsed) throw new DiagnoseFailure("malformed_answer");
    const diagnosis = keepInTrim(parsed, check.startSec, check.endSec);
    // Another instance may have diagnosed the same check meanwhile; the first saved answer wins everywhere.
    if (await storage.createJson(diagnosisPath(id, key), diagnosis)) return diagnosis;
    const winner = await storage.readJson<Diagnosis>(diagnosisPath(id, key));
    if (!winner) throw new DiagnoseFailure("lost_saved_answer");
    return winner;
  }

  app.post<{ Params: { id: string } }>("/api/uploads/:id/diagnose", async (req, reply) => {
    const { id } = req.params;
    const meta = ID.test(id) ? await storage.readJson<StoredUpload>(`uploads/${id}/meta.json`) : null;
    if (!meta) return reply.code(404).send({ message: "Upload not found." });

    const check = await storage.readJson<StoredCheck>(checkPath(id));
    if (!check) return reply.code(409).send({ message: "The video hasn't been checked yet." });
    const key = checkKey(check);

    const saved = await storage.readJson<Diagnosis>(diagnosisPath(id, key));
    if (saved) {
      await report(req, id, key, check, saved);
      return saved;
    }

    const flightKey = `${id}:${key}`;
    let work = inFlight.get(flightKey);
    if (!work) {
      work = run(id, key, meta, check).finally(() => inFlight.delete(flightKey));
      inFlight.set(flightKey, work);
    }
    try {
      const diagnosis = await work;
      await report(req, id, key, check, diagnosis);
      return diagnosis;
    } catch (err) {
      req.log.error({ uploadId: id, reason: failureCode(err) }, "diagnosis failed");
      return reply.code(502).send(SERVER_ERROR);
    }
  });
}

import { GoogleGenAI, Type } from "@google/genai";
import type { VideoCheck } from "../shared/types";

export type CheckInput = {
  videoUri: string;
  videoMimeType: string;
  startSec: number;
  endSec: number;
  note?: string;
  place?: string;
  voiceUri?: string;
  voiceMimeType?: string;
};

export interface Gemini {
  checkVideo(input: CheckInput): Promise<VideoCheck>;
}

/** Validates Gemini's JSON. Returns null if it is malformed or incomplete. */
export function parseCheck(text: string): VideoCheck | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  const c = v as Record<string, unknown>;
  if (
    typeof c !== "object" || c === null ||
    typeof c.ok !== "boolean" ||
    typeof c.junctionType !== "string" ||
    typeof c.trafficVisible !== "boolean" ||
    typeof c.cameraStable !== "boolean" ||
    !Array.isArray(c.problems) || !c.problems.every((p) => typeof p === "string")
  ) {
    return null;
  }
  return {
    ok: c.ok,
    junctionType: c.junctionType,
    trafficVisible: c.trafficVisible,
    cameraStable: c.cameraStable,
    problems: c.problems as string[],
  };
}

const PROMPT = `You are checking a phone video before a traffic engineer studies why a road junction jams.
Decide if the clip is usable. It is usable when it shows a road junction (or a merge/approach to one),
moving or queued vehicles are visible, and the camera is steady enough to follow vehicles.
For each problem, write one short plain sentence a commuter understands, followed by a practical tip,
e.g. "The camera moves a lot. Rest the phone on the railing and film again."
Set ok to false only if the clip cannot be used. Describe the junction type in a few words,
e.g. "4-way signalised", "T-junction, no lights", "expressway slip road merge".`;

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ok: { type: Type.BOOLEAN },
    junctionType: { type: Type.STRING },
    trafficVisible: { type: Type.BOOLEAN },
    cameraStable: { type: Type.BOOLEAN },
    problems: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ["ok", "junctionType", "trafficVisible", "cameraStable", "problems"],
};

export function createGemini(opts: { project: string; location: string; model: string }): Gemini {
  const ai = new GoogleGenAI({ vertexai: true, project: opts.project, location: opts.location });
  return {
    async checkVideo(input) {
      const parts: object[] = [
        {
          fileData: { fileUri: input.videoUri, mimeType: input.videoMimeType },
          // Trim without re-encoding; a low frame rate keeps the check cheap.
          videoMetadata: { startOffset: `${input.startSec}s`, endOffset: `${input.endSec}s`, fps: 0.5 },
        },
      ];
      if (input.voiceUri) {
        parts.push({ fileData: { fileUri: input.voiceUri, mimeType: input.voiceMimeType } });
        parts.push({ text: "The audio above is the commuter's voice note about this junction." });
      }
      const context = [
        input.place && `Place given by the commuter: ${input.place}`,
        input.note && `Commuter's note: ${input.note}`,
      ].filter(Boolean).join("\n");
      parts.push({ text: context ? `${PROMPT}\n\n${context}` : PROMPT });

      const res = await ai.models.generateContent({
        model: opts.model,
        contents: [{ role: "user", parts }],
        config: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0 },
      });
      const check = parseCheck(res.text ?? "");
      if (!check) throw new Error(`Gemini returned malformed JSON: ${res.text}`);
      return check;
    },
  };
}

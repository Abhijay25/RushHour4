import { GoogleGenAI, Type } from "@google/genai";
import type { JsonModel } from "./interactions";
import type { VideoCheck } from "../shared/types";
import { parseCheck } from "../shared/videoCheck";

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

export { parseCheck };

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

export function createGemini(opts: { project: string; location: string; model: string; call?: JsonModel }): Gemini {
  const ai = opts.call ? undefined : new GoogleGenAI({ vertexai: true, project: opts.project, location: opts.location });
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

      const text = opts.call
        ? await opts.call(parts, SCHEMA, 0)
        : ((
            await ai!.models.generateContent({
              model: opts.model,
              contents: [{ role: "user", parts }],
              config: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0 },
            })
          ).text ?? "");
      const check = parseCheck(text);
      if (!check) throw new Error(`Gemini returned malformed JSON: ${text}`);
      return check;
    },
  };
}

/** What Gemini says about whether a clip is usable. */
export type VideoCheck = {
  ok: boolean;
  junctionType: string;
  trafficVisible: boolean;
  cameraStable: boolean;
  /** Plain-language problems with a tip, e.g. "The camera moves a lot. Rest the phone on the railing." */
  problems: string[];
};

export type VideoMeta = { fileName: string; mimeType: string; sizeBytes: number };
export type VoiceMeta = { mimeType: string; sizeBytes: number; durationSec: number };

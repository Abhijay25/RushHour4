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

/** A moment in the video that shows a cause, in seconds from the start of the full video. */
export type Evidence = { atSec: number; what: string };

export type JamCause = { title: string; explanation: string; evidence: Evidence[] };

/** Vehicles counted on one approach during the kept part, per movement. */
export type TurnCount = { approach: string; left: number; straight: number; right: number; perMinutes: number };

/** Light timings seen in the video. greenSec is keyed by approach. */
export type SignalTiming = { cycleSec?: number; greenSec?: Record<string, number> };

/** Gemini's explanation of why the junction in the clip jams. */
export type Diagnosis = {
  summary: string;
  causes: JamCause[];
  turnCounts: TurnCount[];
  signal: SignalTiming | null;
  confidence: "low" | "medium" | "high";
};

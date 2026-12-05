import type { VideoCheck } from "./types";

/** Returns the value as a VideoCheck, or null if any field is missing or the wrong type. */
export function toVideoCheck(v: unknown): VideoCheck | null {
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

/** Validates Gemini's JSON. Returns null if it is malformed or incomplete. */
export function parseCheck(text: string): VideoCheck | null {
  try {
    return toVideoCheck(JSON.parse(text));
  } catch {
    return null;
  }
}

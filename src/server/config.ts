import { VIDEO_TYPES } from "../shared/validation";

export type Config = {
  port: number;
  fakeCloud: boolean;
  project: string;
  location: string;
  bucket: string;
  geminiModel: string;
  /** Set to call Gemini through the Interactions API with a key instead of Vertex AI. */
  geminiApiKey?: string;
  sampleVideo: { path: string; mimeType: string; durationSec: number };
};

type Env = Record<string, string | undefined>;

const FAKE_SAMPLE_DURATION_SEC = 180;

/** Reads and validates the server's environment. Throws one message naming every problem. */
export function loadConfig(env: Env): Config {
  const get = (name: string) => env[name]?.trim() || undefined;
  const fakeCloud = get("FAKE_CLOUD") === "1";
  const problems: string[] = [];

  const required = (name: string) => {
    const v = get(name);
    if (!v) problems.push(`${name} is not set`);
    return v ?? "";
  };
  const positiveNumber = (name: string, raw: string | undefined, fallback: number) => {
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) problems.push(`${name} must be a positive number, got "${raw}"`);
    return n;
  };

  const geminiModel = required("GEMINI_MODEL");
  const project = fakeCloud ? get("GCP_PROJECT") ?? "" : required("GCP_PROJECT");
  const bucket = fakeCloud ? get("GCS_BUCKET") ?? "" : required("GCS_BUCKET");
  const rawDuration = fakeCloud ? get("SAMPLE_VIDEO_DURATION_SEC") : required("SAMPLE_VIDEO_DURATION_SEC") || undefined;
  const durationSec = positiveNumber("SAMPLE_VIDEO_DURATION_SEC", rawDuration, FAKE_SAMPLE_DURATION_SEC);
  const port = positiveNumber("PORT", get("PORT"), 8080);

  const samplePath = get("SAMPLE_VIDEO_PATH") ?? "samples/junction.mp4";
  const ext = samplePath.split(".").pop()?.toLowerCase();
  const mimeType = Object.keys(VIDEO_TYPES).find((m) => VIDEO_TYPES[m] === ext);
  if (!mimeType) problems.push(`SAMPLE_VIDEO_PATH must end in .mp4, .mov or .webm, got "${samplePath}"`);

  if (problems.length) throw new Error(`Invalid server config: ${problems.join("; ")}.`);
  return {
    port,
    fakeCloud,
    project,
    location: get("GCP_LOCATION") ?? "us-central1",
    bucket,
    geminiModel,
    geminiApiKey: get("GEMINI_API_KEY"),
    sampleVideo: { path: samplePath, mimeType: mimeType!, durationSec },
  };
}

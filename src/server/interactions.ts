import { Storage as GcsClient } from "@google-cloud/storage";

/** One Gemini call that answers JSON for a schema. `parts` use the Vertex generateContent shape. */
export type JsonModel = (parts: object[], schema: object, temperature: number) => Promise<string>;

type Part = {
  text?: string;
  fileData?: { fileUri: string; mimeType: string };
  videoMetadata?: { startOffset?: string; endOffset?: string; fps?: number };
};

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";

/** Vertex schemas use Type.OBJECT ("OBJECT"); the Interactions API takes JSON Schema ("object"). */
export function toJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema).map(([k, v]) => [k, k === "type" && typeof v === "string" ? v.toLowerCase() : toJsonSchema(v)]),
  );
}

/** Interactions input from Vertex-shaped parts. Media is sent inline, since Gemini can't read the private bucket. */
export async function toInteractionInput(parts: object[], readBytes: (uri: string) => Promise<Buffer>): Promise<object[]> {
  return Promise.all(
    (parts as Part[]).map(async (p) => {
      if (p.fileData) {
        const kind = p.fileData.mimeType.startsWith("audio/") ? "audio" : "video";
        const data = (await readBytes(p.fileData.fileUri)).toString("base64");
        const m = p.videoMetadata;
        const processing = m && { type: "static", start_offset: m.startOffset, end_offset: m.endOffset, fps: m.fps };
        return { type: kind, data, mime_type: p.fileData.mimeType, ...(processing ? { processing } : {}) };
      }
      return { type: "text", text: p.text ?? "" };
    }),
  );
}

/** The text of the model's answer, or null when the response has none. */
export function interactionText(body: unknown): string | null {
  const steps = (body as { steps?: { type?: string; content?: { type?: string; text?: string }[] }[] } | null)?.steps;
  if (!Array.isArray(steps)) return null;
  const text = steps
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
  return text || null;
}

/** Reads gs://bucket/path objects with the service's own credentials. */
export function gcsReader(): (uri: string) => Promise<Buffer> {
  const gcs = new GcsClient();
  return async (uri) => {
    const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri);
    if (!m) throw new Error("not a gs:// uri");
    const [buf] = await gcs.bucket(m[1]).file(m[2]).download();
    return buf;
  };
}

/** Gemini through the Interactions API with an API key (the only way the event project serves Gemini 4). */
export function createInteractionsModel(opts: {
  apiKey: string;
  model: string;
  readBytes: (uri: string) => Promise<Buffer>;
  fetch?: typeof fetch;
}): JsonModel {
  const doFetch = opts.fetch ?? fetch;
  return async (parts, schema, temperature) => {
    const res = await doFetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify({
        model: opts.model,
        store: false,
        input: await toInteractionInput(parts, opts.readBytes),
        generation_config: { temperature },
        response_format: { type: "text", mime_type: "application/json", schema: toJsonSchema(schema) },
      }),
    });
    // The error body can echo the commuter's note, so only the status goes into the message.
    if (!res.ok) throw new Error(`gemini_interactions_${res.status}`);
    const text = interactionText(await res.json());
    if (text === null) throw new Error("gemini_interactions_empty");
    return text;
  };
}

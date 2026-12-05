import { describe, expect, it, vi } from "vitest";
import { Type } from "@google/genai";
import { createInteractionsModel, interactionText, toInteractionInput, toJsonSchema } from "../../src/server/interactions";

describe("toJsonSchema", () => {
  it("lowercases Vertex types at every level and keeps the rest", () => {
    const schema = {
      type: Type.OBJECT,
      properties: { causes: { type: Type.ARRAY, items: { type: Type.STRING } }, n: { type: Type.NUMBER } },
      required: ["causes"],
    };
    expect(toJsonSchema(schema)).toEqual({
      type: "object",
      properties: { causes: { type: "array", items: { type: "string" } }, n: { type: "number" } },
      required: ["causes"],
    });
  });

  it("leaves a property that is itself called type alone", () => {
    expect(toJsonSchema({ type: "OBJECT", properties: { type: { type: "STRING" } } })).toEqual({
      type: "object",
      properties: { type: { type: "string" } },
    });
  });
});

describe("toInteractionInput", () => {
  it("sends video inline with its trim and fps, audio inline, and text as text", async () => {
    const readBytes = vi.fn(async (uri: string) => Buffer.from(uri));
    const input = await toInteractionInput(
      [
        { fileData: { fileUri: "gs://b/v.mp4", mimeType: "video/mp4" }, videoMetadata: { startOffset: "10s", endOffset: "40s", fps: 1 } },
        { fileData: { fileUri: "gs://b/n.webm", mimeType: "audio/webm" } },
        { text: "why does it jam?" },
      ],
      readBytes,
    );
    expect(input).toEqual([
      {
        type: "video",
        data: Buffer.from("gs://b/v.mp4").toString("base64"),
        mime_type: "video/mp4",
        processing: { type: "static", start_offset: "10s", end_offset: "40s", fps: 1 },
      },
      { type: "audio", data: Buffer.from("gs://b/n.webm").toString("base64"), mime_type: "audio/webm" },
      { type: "text", text: "why does it jam?" },
    ]);
  });
});

describe("interactionText", () => {
  it("joins the text of the model output and skips thoughts", () => {
    const body = {
      steps: [
        { type: "thought", signature: "x" },
        { type: "model_output", content: [{ type: "text", text: '{"ok":' }, { type: "text", text: "true}" }] },
      ],
    };
    expect(interactionText(body)).toBe('{"ok":true}');
  });

  it("is null when there is no answer", () => {
    expect(interactionText({ steps: [{ type: "thought" }] })).toBeNull();
    expect(interactionText(null)).toBeNull();
  });
});

describe("createInteractionsModel", () => {
  const ok = { steps: [{ type: "model_output", content: [{ type: "text", text: '{"ok":true}' }] }] };

  it("posts the model, key, temperature and JSON schema, and returns the answer text", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(ok), { status: 200 }));
    const call = createInteractionsModel({ apiKey: "k", model: "gemini-4-carbon", readBytes: async () => Buffer.from(""), fetch });
    expect(await call([{ text: "hi" }], { type: Type.OBJECT, properties: {} }, 0.2)).toBe('{"ok":true}');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "gemini-4-carbon",
      store: false,
      input: [{ type: "text", text: "hi" }],
      generation_config: { temperature: 0.2 },
      response_format: { type: "text", mime_type: "application/json", schema: { type: "object", properties: {} } },
    });
  });

  it("throws with the status only, never the upstream body", async () => {
    const fetch = vi.fn(async () => new Response("echo of the commuter's note", { status: 400 }));
    const call = createInteractionsModel({ apiKey: "k", model: "m", readBytes: async () => Buffer.from(""), fetch });
    await expect(call([{ text: "hi" }], {}, 0)).rejects.toThrow(/^gemini_interactions_400$/);
  });
});

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeGemini, createFakeStorage, registerFakeCloud, type FakeStorage } from "../../src/server/fakeCloud";

let dir: string;
let storage: FakeStorage;
let app: FastifyInstance;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fake-cloud-test-"));
  storage = createFakeStorage(dir);
  app = Fastify();
  await app.register(registerFakeCloud(storage));
});
afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const put = (url: string, range: string, body?: Buffer) =>
  app.inject({ method: "PUT", url, headers: { "content-range": range }, payload: body });

describe("fake storage JSON", () => {
  it("writes and reads JSON, and returns null for a missing object", async () => {
    await storage.writeJson("uploads/a/meta.json", { x: 1 });
    expect(await storage.readJson("uploads/a/meta.json")).toEqual({ x: 1 });
    expect(await storage.exists("uploads/a/meta.json")).toBe(true);
    expect(await storage.readJson("uploads/b/meta.json")).toBeNull();
    expect(await storage.exists("uploads/b/meta.json")).toBe(false);
  });

  it("lists objects under a prefix, and nothing for a prefix with no objects", async () => {
    await storage.writeJson("reports/a.json", {});
    await storage.writeJson("reports/b.json", {});
    await storage.writeJson("uploads/a/check.json", {});
    expect((await storage.list("reports/")).sort()).toEqual(["reports/a.json", "reports/b.json"]);
    expect(await storage.list("boxes/")).toEqual([]);
  });

  it("creates an object only when nothing is there yet", async () => {
    expect(await storage.createJson("uploads/a/diagnosis-k.json", { n: 1 })).toBe(true);
    expect(await storage.createJson("uploads/a/diagnosis-k.json", { n: 2 })).toBe(false);
    expect(await storage.readJson("uploads/a/diagnosis-k.json")).toEqual({ n: 1 });
  });

  it("a writer that loses the create always reads the winner's complete JSON", async () => {
    const big = (n: number) => ({ n, pad: "x".repeat(8 * 1024 * 1024) });
    for (let i = 0; i < 10; i++) {
      const path = `uploads/race/diagnosis-${i}.json`;
      const results = await Promise.all([1, 2, 3].map(async (n) => {
        const won = await storage.createJson(path, big(n));
        return { won, read: await storage.readJson<{ n: number }>(path) };
      }));
      expect(results.filter((r) => r.won)).toHaveLength(1);
      const winner = results.find((r) => r.won)!.read!.n;
      expect(results.every((r) => r.read?.n === winner)).toBe(true);
    }
    expect((await storage.list("uploads/race/")).every((p) => !p.endsWith(".tmp"))).toBe(true);
  });

  it("refuses paths that leave its folder", async () => {
    await expect(storage.writeJson("../escape.json", {})).rejects.toThrow();
  });
});

describe("fake resumable upload", () => {
  it("accepts chunks with 308 and a Range header, then 200 when the last byte arrives", async () => {
    const url = await storage.createUploadUrl("uploads/u1/video.mp4", "video/mp4", undefined);
    expect(url).toMatch(/^\/fake-gcs\/upload\//);

    const first = await put(url, "bytes 0-3/10", Buffer.from("abcd"));
    expect(first.statusCode).toBe(308);
    expect(first.headers.range).toBe("bytes=0-3");
    expect(await storage.exists("uploads/u1/video.mp4")).toBe(false);

    const last = await put(url, "bytes 4-9/10", Buffer.from("efghij"));
    expect(last.statusCode).toBe(200);
    expect(await storage.exists("uploads/u1/video.mp4")).toBe(true);
  });

  it("answers a status query with what it has, so the client can resume", async () => {
    const url = await storage.createUploadUrl("uploads/u2/video.mp4", "video/mp4", undefined);
    const empty = await put(url, "bytes */10");
    expect(empty.statusCode).toBe(308);
    expect(empty.headers.range).toBeUndefined();

    await put(url, "bytes 0-3/10", Buffer.from("abcd"));
    const partial = await put(url, "bytes */10");
    expect(partial.statusCode).toBe(308);
    expect(partial.headers.range).toBe("bytes=0-3");

    await put(url, "bytes 4-9/10", Buffer.from("efghij"));
    expect((await put(url, "bytes */10")).statusCode).toBe(200);
  });

  it("ignores a chunk that repeats bytes it already has and reports the real offset", async () => {
    const url = await storage.createUploadUrl("uploads/u3/video.mp4", "video/mp4", undefined);
    await put(url, "bytes 0-3/10", Buffer.from("abcd"));
    const again = await put(url, "bytes 0-3/10", Buffer.from("abcd"));
    expect(again.statusCode).toBe(308);
    expect(again.headers.range).toBe("bytes=0-3");
  });

  it("accepts chunks bigger than Fastify's default 1 MB body limit", async () => {
    const size = 8 * 1024 * 1024;
    const url = await storage.createUploadUrl("uploads/u4/video.mp4", "video/mp4", undefined);
    const res = await put(url, `bytes 0-${size - 1}/${size}`, Buffer.alloc(size));
    expect(res.statusCode).toBe(200);
  });

  it("stores each byte once when retried chunks arrive at the same time", async () => {
    const url = await storage.createUploadUrl("uploads/u6/video.mp4", "video/mp4", undefined);
    const chunk = Buffer.from("abcd");
    await Promise.all([put(url, "bytes 0-3/10", chunk), put(url, "bytes 0-3/10", chunk), put(url, "bytes 0-3/10", chunk)]);
    const status = await put(url, "bytes */10");
    expect(status.headers.range).toBe("bytes=0-3");
    expect((await put(url, "bytes 4-9/10", Buffer.from("efghij"))).statusCode).toBe(200);
    expect(await readFile(join(dir, "uploads/u6/video.mp4"), "utf8")).toBe("abcdefghij");
  });

  it("keeps a failed finish retryable: the status probe publishes the object once it can", async () => {
    const url = await storage.createUploadUrl("uploads/u7/video.mp4", "video/mp4", undefined);
    // A non-empty folder at the target path makes the final rename fail.
    await mkdir(join(dir, "uploads/u7/video.mp4"), { recursive: true });
    await writeFile(join(dir, "uploads/u7/video.mp4/blocker"), "x");
    expect((await put(url, "bytes 0-9/10", Buffer.from("abcdefghij"))).statusCode).toBe(500);
    expect(await storage.exists("uploads/u7/video.mp4/blocker")).toBe(true);

    await rm(join(dir, "uploads/u7/video.mp4"), { recursive: true });
    expect((await put(url, "bytes */10")).statusCode).toBe(200);
    expect(await readFile(join(dir, "uploads/u7/video.mp4"), "utf8")).toBe("abcdefghij");
  });

  it("keeps the total from the first chunk and rejects requests that change it", async () => {
    const url = await storage.createUploadUrl("uploads/u8/video.mp4", "video/mp4", undefined);
    await put(url, "bytes 0-3/10", Buffer.from("abcd"));
    expect((await put(url, "bytes */4")).statusCode).toBe(400);
    expect((await put(url, "bytes 4-5/6", Buffer.from("ef"))).statusCode).toBe(400);
    expect(await storage.exists("uploads/u8/video.mp4")).toBe(false);
    expect((await put(url, "bytes */10")).headers.range).toBe("bytes=0-3");
  });

  it("returns 404 for an unknown session", async () => {
    expect((await put("/fake-gcs/upload/nope", "bytes */10")).statusCode).toBe(404);
  });

  it("rejects a missing or malformed Content-Range with 400", async () => {
    const url = await storage.createUploadUrl("uploads/u5/video.mp4", "video/mp4", undefined);
    expect((await put(url, "nonsense", Buffer.from("a"))).statusCode).toBe(400);
  });
});

describe("fake read URL", () => {
  it("serves the object with Range support", async () => {
    await mkdir(join(dir, "samples"), { recursive: true });
    await writeFile(join(dir, "samples/junction.mp4"), "0123456789");
    const url = await storage.createReadUrl("samples/junction.mp4");
    const res = await app.inject({ method: "GET", url, headers: { range: "bytes=2-5" } });
    expect(res.statusCode).toBe(206);
    expect(res.body).toBe("2345");
  });
});

describe("fake Gemini", () => {
  it("returns a usable check after the delay", async () => {
    vi.useFakeTimers();
    try {
      const gemini = createFakeGemini(3000);
      let done = false;
      const p = gemini.checkVideo({ videoUri: "x", videoMimeType: "video/mp4", startSec: 0, endSec: 60 }).then((c) => {
        done = true;
        return c;
      });
      await vi.advanceTimersByTimeAsync(2999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await p).ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

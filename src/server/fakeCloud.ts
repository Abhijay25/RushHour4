// Local stand-ins for Cloud Storage and Gemini, so the app runs end to end with FAKE_CLOUD=1.
import { randomUUID } from "node:crypto";
import { appendFile, link, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import type { Storage } from "./storage";
import type { Gemini } from "./gemini";
import type { Suggester } from "./suggest";
import type { Diagnoser } from "./diagnose";
import type { VideoCheck } from "../shared/types";

const UPLOAD_PREFIX = "/fake-gcs/upload/";
const READ_PREFIX = "/fake-gcs/read/";
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;

/** total is set by the first chunk; later requests must declare the same total. */
type Session = { path: string; received: number; total?: number; done: boolean; queue: Promise<unknown> };

export type FakeStorage = Storage & { dir: string; sessions: Map<string, Session> };

export function createFakeStorage(dir: string): FakeStorage {
  const root = resolve(dir);
  const sessions = new Map<string, Session>();
  const fileFor = (path: string) => {
    const full = resolve(root, path);
    if (!full.startsWith(root + sep)) throw new Error(`Path leaves the fake bucket: ${path}`);
    return full;
  };
  const exists = (full: string) => stat(full).then(() => true, () => false);

  return {
    dir: root,
    sessions,
    async createUploadUrl(path) {
      fileFor(path);
      const id = randomUUID();
      sessions.set(id, { path, received: 0, done: false, queue: Promise.resolve() });
      return `${UPLOAD_PREFIX}${id}`;
    },
    async createReadUrl(path) {
      fileFor(path);
      return `${READ_PREFIX}${path}`;
    },
    exists: (path) => exists(fileFor(path)),
    async writeJson(path, data) {
      const full = fileFor(path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, JSON.stringify(data));
    },
    async readJson<T>(path: string) {
      const full = fileFor(path);
      if (!(await exists(full))) return null;
      return JSON.parse(await readFile(full, "utf8")) as T;
    },
    async createJson(path, data) {
      const full = fileFor(path);
      await mkdir(dirname(full), { recursive: true });
      // Write in full first, then link into place, so a reader never sees a half-written file.
      const tmp = `${full}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(data));
      try {
        await link(tmp, full);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw err;
      } finally {
        await unlink(tmp).catch(() => {});
      }
    },
    async list(prefix) {
      // Objects live in folders, so read the folder the prefix ends in and match the rest.
      const folder = prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/") + 1) : "";
      const base = folder ? fileFor(folder) : root;
      if (!(await exists(base))) return [];
      const entries = await readdir(base, { recursive: true, withFileTypes: true });
      return entries
        .filter((e) => e.isFile())
        .map((e) => relative(root, join(e.parentPath, e.name)).split(sep).join("/"))
        .filter((p) => p.startsWith(prefix) && !p.startsWith(".sessions/"));
    },
    gsUri: (path) => `gs://fake-bucket/${path}`,
  };
}

/** "bytes 0-99/1000" -> chunk; "bytes *\/1000" -> status query. */
function parseContentRange(header: string | undefined) {
  const status = header?.match(/^bytes \*\/(\d+)$/);
  if (status) return { status: true as const, total: Number(status[1]) };
  const chunk = header?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (!chunk) return null;
  const [start, end, total] = chunk.slice(1).map(Number);
  return end < start || end >= total ? null : { status: false as const, start, end, total };
}

/** Routes that play the part of Cloud Storage: the resumable upload protocol and object reads. */
export function registerFakeCloud(storage: FakeStorage) {
  return async (app: FastifyInstance) => {
    const sessionDir = join(storage.dir, ".sessions");
    await mkdir(sessionDir, { recursive: true });

    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: MAX_CHUNK_BYTES }, (_req, body, done) => done(null, body));

    app.put<{ Params: { id: string } }>(`${UPLOAD_PREFIX}:id`, async (req, reply) => {
      const session = storage.sessions.get(req.params.id);
      if (!session) return reply.code(404).send({ message: "No such upload session." });
      const range = parseContentRange(req.headers["content-range"]);
      if (!range) return reply.code(400).send({ message: "Bad Content-Range." });

      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!range.status && body.length !== range.end - range.start + 1) {
        return reply.code(400).send({ message: "Chunk size does not match Content-Range." });
      }
      const partFile = join(sessionDir, req.params.id);

      // One request at a time per session, so retried chunks cannot both pass the offset check.
      const work = session.queue.then(async () => {
        if (session.total === undefined && !range.status && range.start === 0) session.total = range.total;
        if (session.total !== undefined && range.total !== session.total) return "badTotal";
        if (!session.done && !range.status && range.start === session.received) {
          await appendFile(partFile, body);
          session.received += body.length;
        }
        if (!session.done && session.received === session.total) {
          // If this fails, received stays at total and the next PUT tries again.
          const target = resolve(storage.dir, session.path);
          await mkdir(dirname(target), { recursive: true });
          await rename(partFile, target);
          session.done = true;
        }
      });
      session.queue = work.catch(() => {});
      if ((await work) === "badTotal") return reply.code(400).send({ message: "Content-Range total does not match the upload." });

      if (session.done) return reply.code(200).send({ name: session.path });
      if (session.received > 0) reply.header("range", `bytes=0-${session.received - 1}`);
      return reply.code(308).send();
    });

    await app.register(fastifyStatic, { root: storage.dir, prefix: READ_PREFIX, decorateReply: false });
  };
}

const CANNED_CHECK: VideoCheck = {
  ok: true,
  junctionType: "4-way signalised (fake check)",
  trafficVisible: true,
  cameraStable: true,
  problems: [],
};

export function createFakeGemini(delayMs = 3000): Gemini {
  return {
    checkVideo: () => new Promise((r) => setTimeout(() => r(structuredClone(CANNED_CHECK)), delayMs)),
  };
}

/** Three changes on the box's own links (the last one deliberately invalid) and one idea that can't be tested. */
export function createFakeSuggester(): Suggester {
  return {
    async suggest(summary) {
      const first = summary.jams[0]?.linkId ?? summary.links[0]?.id ?? "no-link";
      const second = summary.jams[1]?.linkId ?? summary.links.find((l) => l.id !== first)?.id ?? first;
      return {
        diagnosis: "Fake diagnosis: the busiest approach has more cars than its lanes can carry at this hour.",
        changes: [
          { title: "One more lane (fake)", why: "More room for the queue on the busiest road.", change: { type: "add_lane", link: first, count: 1 } },
          { title: "Close for roadworks (fake)", why: "Shows where drivers go when this road closes.", change: { type: "close_road", link: second } },
          {
            title: "Slip road (fake, invalid)",
            why: "Uses nodes that are not in the box, so it is dropped.",
            change: { type: "split_road", from: "fake-node-1", to: "fake-node-2", lanes: 1 },
          },
        ],
        notTested: [{ title: "Shade at the bus stop (fake)", why: "People wait in the sun; not something the traffic model can test." }],
        dropped: [],
      };
    },
    async refine() {
      return [];
    },
  };
}

/** A canned diagnosis whose moments fall inside the kept part, as the real one's should. */
function cannedDiagnosis(startSec: number, endSec: number) {
  const at = (share: number) => Math.round(startSec + (endSec - startSec) * share);
  const minutes = Math.round(((endSec - startSec) / 60) * 10) / 10;
  return {
    summary: "Right-turning cars queue out of a short turn pocket and block the inner straight lane (fake diagnosis).",
    causes: [
      {
        title: "Short right-turn pocket",
        explanation: "The pocket holds about 6 cars. Longer queues spill into the inner straight lane and stop it.",
        evidence: [
          { atSec: at(0.1), what: "The right-turn queue reaches past the end of the pocket." },
          { atSec: at(0.3), what: "Straight-ahead cars wait behind the turning queue on a green light." },
        ],
      },
      {
        title: "Bus pulling out of the stop",
        explanation: "A bus leaving the stop just before the junction cuts across the outer lane.",
        evidence: [{ atSec: at(0.6), what: "A bus pulls out and the outer lane stops." }],
      },
    ],
    turnCounts: [
      { approach: "From the bottom of the frame", left: 9, straight: 46, right: 23, perMinutes: minutes },
      { approach: "From the left of the frame", left: 4, straight: 31, right: 7, perMinutes: minutes },
    ],
    signal: { cycleSec: 120, green: [{ approach: "From the bottom of the frame", sec: 40 }] },
    confidence: "medium",
  };
}

export function createFakeDiagnoser(delayMs = 3000): Diagnoser {
  return {
    diagnose: (input) =>
      new Promise((r) => setTimeout(() => r(JSON.stringify(cannedDiagnosis(input.startSec, input.endSec))), delayMs)),
  };
}

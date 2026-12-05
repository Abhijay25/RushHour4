import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import {
  baseMime,
  checkDuration,
  checkKeptRange,
  checkSize,
  checkVideoType,
  checkVoice,
  firstFailure,
  LIMITS,
  VIDEO_TYPES,
  VOICE_TYPES,
} from "../shared/validation";
import type { Storage } from "./storage";
import type { Gemini } from "./gemini";
import { registerBoxes, type BoxDeps } from "./boxes";
import { registerDiagnose, type Diagnoser } from "./diagnose";
import { parseGivenPlace, registerPlaces, type PlaceSearch } from "./places";
import { registerReports } from "./reports";

export type Deps = {
  storage: Storage;
  gemini: Gemini;
  diagnoser?: Diagnoser;
  sampleVideo: { path: string; mimeType: string; durationSec: number };
  boxes?: BoxDeps;
  places?: PlaceSearch;
};

/** Stored at uploads/{id}/meta.json so any Cloud Run instance can finish the upload. */
type UploadMeta = {
  videoPath: string;
  videoMimeType: string;
  durationSec: number;
  voicePath?: string;
  voiceMimeType?: string;
  createdAt: string;
};

const ID = /^[0-9a-f-]{36}$/;
const metaPath = (id: string) => `uploads/${id}/meta.json`;

/** Request logs leave out the query string, since place searches carry what the commuter typed. */
export const requestForLog = (req: { method: string; url: string }) => ({ method: req.method, url: req.url.split("?")[0] });

export function buildApp(deps: Deps) {
  const app = Fastify({ logger: process.env.NODE_ENV === "production" && { serializers: { req: requestForLog } } });

  app.get("/healthz", async () => ({ ok: true }));

  // A redirect to a signed URL lets Cloud Storage answer the Range requests phones need to play video.
  // No HEAD: the signed URL is only valid for GET.
  app.get("/sample.mp4", { exposeHeadRoute: false }, async (req, reply) => {
    try {
      const url = await deps.storage.createReadUrl(deps.sampleVideo.path).catch((err) => {
        if (!deps.storage.readRange) throw err;
        req.log.warn({ err }, "cannot sign the sample URL; streaming it instead");
        return null;
      });
      if (url) return reply.header("cache-control", "no-store").redirect(url, 302);
      const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
      const start = m ? Number(m[1]) : 0;
      const { size, stream } = await deps.storage.readRange!(deps.sampleVideo.path, start, m?.[2] ? Number(m[2]) : undefined);
      const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      reply.header("content-type", deps.sampleVideo.mimeType).header("accept-ranges", "bytes").header("content-length", end - start + 1);
      if (m) reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`);
      return reply.send(stream);
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ message: "Something went wrong on our side.", retryable: true });
    }
  });

  app.post<{
    Body: {
      video?: { fileName?: string; sizeBytes?: number; mimeType?: string; durationSec?: number };
      voice?: { sizeBytes?: number; mimeType?: string };
    };
  }>("/api/uploads", async (req, reply) => {
    const v = req.body?.video;
    if (!v || typeof v.mimeType !== "string" || typeof v.sizeBytes !== "number" || typeof v.durationSec !== "number") {
      return reply.code(400).send({ message: "Missing video details." });
    }
    const voice = req.body.voice;
    const failure = firstFailure(
      checkVideoType(v.mimeType),
      checkSize(v.sizeBytes),
      checkDuration(v.durationSec),
      voice ? checkVoice({ mimeType: String(voice.mimeType), sizeBytes: Number(voice.sizeBytes) }) : { ok: true },
    );
    if (!failure.ok) return reply.code(400).send({ message: failure.message });

    const id = randomUUID();
    const origin = req.headers.origin;
    const videoMime = baseMime(v.mimeType);
    const videoPath = `uploads/${id}/video.${VIDEO_TYPES[videoMime]}`;
    const meta: UploadMeta = { videoPath, videoMimeType: videoMime, durationSec: v.durationSec, createdAt: new Date().toISOString() };
    const videoUploadUrl = await deps.storage.createUploadUrl(videoPath, videoMime, origin);

    let voiceUploadUrl: string | undefined;
    if (voice) {
      const voiceMime = baseMime(String(voice.mimeType));
      meta.voicePath = `uploads/${id}/voice.${VOICE_TYPES[voiceMime]}`;
      meta.voiceMimeType = voiceMime;
      voiceUploadUrl = await deps.storage.createUploadUrl(meta.voicePath, voiceMime, origin);
    }
    await deps.storage.writeJson(metaPath(id), meta);
    return { uploadId: id, videoUploadUrl, voiceUploadUrl };
  });

  app.post("/api/uploads/sample", async () => {
    const id = randomUUID();
    const s = deps.sampleVideo;
    const meta: UploadMeta = { videoPath: s.path, videoMimeType: s.mimeType, durationSec: s.durationSec, createdAt: new Date().toISOString() };
    await deps.storage.writeJson(metaPath(id), meta);
    return { uploadId: id, durationSec: s.durationSec };
  });

  app.post<{
    Params: { id: string };
    Body: { startSec?: number; endSec?: number; note?: string; place?: unknown };
  }>("/api/uploads/:id/complete", async (req, reply) => {
    const { id } = req.params;
    const meta = ID.test(id) ? await deps.storage.readJson<UploadMeta>(metaPath(id)) : null;
    if (!meta) return reply.code(404).send({ message: "Upload not found." });

    const { startSec, endSec } = req.body ?? {};
    if (typeof startSec !== "number" || typeof endSec !== "number") {
      return reply.code(400).send({ message: "Missing trim range." });
    }
    const given = parseGivenPlace(req.body.place);
    if (!given.ok) return reply.code(400).send({ message: given.message });
    const range = checkKeptRange(startSec, endSec);
    if (!range.ok) return reply.code(400).send({ message: range.message });
    if (endSec > meta.durationSec + 1) return reply.code(400).send({ message: "The trim goes past the end of the video." });

    if (!(await deps.storage.exists(meta.videoPath))) {
      return reply.code(409).send({ message: "The video hasn't finished uploading yet." });
    }
    const hasVoice = meta.voicePath ? await deps.storage.exists(meta.voicePath) : false;
    const note = typeof req.body.note === "string" ? req.body.note.slice(0, LIMITS.maxNoteChars).trim() : "";
    const place = given.place.label;
    const { postal, lat, lng } = given.place;
    const location = lat !== undefined ? { postal, lat, lng } : {};

    try {
      const check = await deps.gemini.checkVideo({
        videoUri: deps.storage.gsUri(meta.videoPath),
        videoMimeType: meta.videoMimeType,
        startSec,
        endSec,
        note: note || undefined,
        place: place || undefined,
        voiceUri: hasVoice ? deps.storage.gsUri(meta.voicePath!) : undefined,
        voiceMimeType: hasVoice ? meta.voiceMimeType : undefined,
      });
      await deps.storage.writeJson(`uploads/${id}/check.json`, { check, startSec, endSec, note, place, ...location });
      return { uploadId: id, check };
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send({ message: "Something went wrong on our side.", retryable: true });
    }
  });

  if (deps.boxes) registerBoxes(app, deps.storage, deps.boxes);

  if (deps.places) registerPlaces(app, deps.places);

  registerReports(app, deps.storage);

  if (deps.diagnoser) registerDiagnose(app, { storage: deps.storage, diagnoser: deps.diagnoser });

  return app;
}

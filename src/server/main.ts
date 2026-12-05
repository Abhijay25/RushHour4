import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import { buildApp, type Deps } from "./app";
import { loadConfig, type Config } from "./config";
import { assign } from "../sim/assign";
import { applyChange, validateChange } from "../sim/changes";
import { calibrate, estimateDemand, speedsFromSegments } from "../sim/demand";
import { rank, score } from "../sim/scores";
import { selectLink } from "../sim/whereItGoes";
import { createDiagnoser } from "./diagnose";
import { createFakeDiagnoser, createFakeGemini, createFakeStorage, createFakeSuggester, registerFakeCloud } from "./fakeCloud";
import { loadBoxNetwork } from "./overpass";
import { createFakePlaceSearch, createPlaceSearch } from "./places";
import { createSuggester } from "./suggest";
import { createGemini } from "./gemini";
import { createInteractionsModel, gcsReader } from "./interactions";
import { createStorage } from "./storage";

let config: Config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const fakeStorage = config.fakeCloud
  ? createFakeStorage(process.env.FAKE_CLOUD_DIR || join(tmpdir(), "rushhour-fake-cloud"))
  : undefined;

const geminiOpts = {
  project: config.project,
  location: config.location,
  model: config.geminiModel,
  call:
    config.geminiApiKey && !config.fakeCloud
      ? createInteractionsModel({ apiKey: config.geminiApiKey, model: config.geminiModel, readBytes: gcsReader() })
      : undefined,
};

const deps: Deps = {
  storage: fakeStorage ?? createStorage(config.bucket),
  gemini: config.fakeCloud
    ? createFakeGemini()
    : createGemini(geminiOpts),
  diagnoser: config.fakeCloud
    ? createFakeDiagnoser()
    : createDiagnoser(geminiOpts),
  sampleVideo: config.sampleVideo,
  places: config.fakeCloud ? createFakePlaceSearch() : createPlaceSearch({ fetch }),
};

const storage = deps.storage;
deps.boxes = {
  suggester: config.fakeCloud
    ? createFakeSuggester()
    : createSuggester(geminiOpts),
  loadBoxNetwork: (bbox) => loadBoxNetwork(bbox, { fetch, storage }),
  speedsFromSegments,
  estimateDemand: (net, { hour, speeds }) => estimateDemand(net, { hour, speedsKmh: speeds ?? undefined }),
  calibrate: (net, demand, speeds) => {
    if (!speeds) return { demand, matchPct: 0 };
    const { scale, matchPct } = calibrate(net, demand, speeds, assign);
    return { demand: demand.map((r) => ({ ...r, vph: r.vph * scale })), matchPct };
  },
  assign,
  validateChange,
  applyChange,
  score,
  rank,
  selectLink,
};

const app = buildApp(deps);

if (fakeStorage) {
  await app.register(registerFakeCloud(fakeStorage));
  if (!(await fakeStorage.exists(config.sampleVideo.path))) {
    console.warn(`FAKE_CLOUD: no sample video. Copy one to ${join(fakeStorage.dir, config.sampleVideo.path)} to try the sample flow.`);
  }
}

const dist = resolve("dist");
if (existsSync(join(dist, "index.html"))) {
  await app.register(fastifyStatic, { root: dist, wildcard: false });
  // Client-side routes get index.html; unknown API routes stay JSON 404s.
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== "GET" || req.url.startsWith("/api/")) {
      return reply.code(404).send({ message: "Not found." });
    }
    return reply.sendFile("index.html");
  });
}

await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`Listening on :${config.port}${config.fakeCloud ? " (FAKE_CLOUD)" : ""}, Gemini via ${geminiOpts.call ? "Interactions API key" : "Vertex AI"}`);

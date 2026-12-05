import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import { buildApp, type Deps } from "./app";
import { loadConfig, type Config } from "./config";
import { createDiagnoser } from "./diagnose";
import { createFakeDiagnoser, createFakeGemini, createFakeStorage, registerFakeCloud } from "./fakeCloud";
import { createGemini } from "./gemini";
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

const deps: Deps = {
  storage: fakeStorage ?? createStorage(config.bucket),
  gemini: config.fakeCloud
    ? createFakeGemini()
    : createGemini({ project: config.project, location: config.location, model: config.geminiModel }),
  diagnoser: config.fakeCloud
    ? createFakeDiagnoser()
    : createDiagnoser({ project: config.project, location: config.location, model: config.geminiModel }),
  sampleVideo: config.sampleVideo,
  // TODO: register the box routes once the road network, demand and traffic model modules are on this branch.
  // boxes: {
  //   suggester: config.fakeCloud
  //     ? createFakeSuggester()
  //     : createSuggester({ project: config.project, location: config.location, model: config.geminiModel }),
  //   loadBoxNetwork: (bbox) => loadBoxNetwork(bbox, { storage }),          // src/server/overpass.ts
  //   speedsFromSegments, estimateDemand, calibrate,                         // src/sim/demand.ts
  //   assign, validateChange, applyChange, score, rank, selectLink,        // src/sim/
  // },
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
console.log(`Listening on :${config.port}${config.fakeCloud ? " (FAKE_CLOUD)" : ""}`);

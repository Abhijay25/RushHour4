import { Storage as GcsClient } from "@google-cloud/storage";

export interface Storage {
  /** A resumable upload session URL the browser can PUT chunks to directly. */
  createUploadUrl(path: string, contentType: string, origin: string | undefined): Promise<string>;
  /** A short-lived URL the browser can GET (with Range requests) to read the object. */
  createReadUrl(path: string): Promise<string>;
  exists(path: string): Promise<boolean>;
  writeJson(path: string, data: unknown): Promise<void>;
  readJson<T = unknown>(path: string): Promise<T | null>;
  /** Writes only if nothing is at path yet. Resolves false when another write got there first. */
  createJson(path: string, data: unknown): Promise<boolean>;
  /** Paths of the objects whose path starts with prefix. */
  list(prefix: string): Promise<string[]>;
  gsUri(path: string): string;
  /** Streams part of an object, for serving video when URLs can't be signed. */
  readRange?(path: string, start: number, end: number | undefined): Promise<{ size: number; stream: NodeJS.ReadableStream }>;
}

const READ_URL_TTL_MS = 60 * 60 * 1000;

export function createStorage(bucketName: string): Storage {
  const bucket = new GcsClient().bucket(bucketName);
  return {
    async createUploadUrl(path, contentType, origin) {
      const [url] = await bucket.file(path).createResumableUpload({ metadata: { contentType }, origin });
      return url;
    },
    async createReadUrl(path) {
      const [url] = await bucket.file(path).getSignedUrl({ version: "v4", action: "read", expires: Date.now() + READ_URL_TTL_MS });
      return url;
    },
    async exists(path) {
      const [e] = await bucket.file(path).exists();
      return e;
    },
    async writeJson(path, data) {
      await bucket.file(path).save(JSON.stringify(data), { contentType: "application/json" });
    },
    async readJson(path) {
      const file = bucket.file(path);
      const [e] = await file.exists();
      if (!e) return null;
      const [buf] = await file.download();
      return JSON.parse(buf.toString("utf8"));
    },
    async createJson(path, data) {
      try {
        await bucket.file(path).save(JSON.stringify(data), {
          contentType: "application/json",
          preconditionOpts: { ifGenerationMatch: 0 },
        });
        return true;
      } catch (err) {
        if ((err as { code?: unknown }).code === 412) return false;
        throw err;
      }
    },
    async list(prefix) {
      const [files] = await bucket.getFiles({ prefix });
      return files.map((f) => f.name);
    },
    gsUri: (path) => `gs://${bucketName}/${path}`,
    async readRange(path, start, end) {
      const file = bucket.file(path);
      const [meta] = await file.getMetadata();
      const size = Number(meta.size);
      return { size, stream: file.createReadStream({ start, end: Math.min(end ?? size - 1, size - 1) }) };
    },
  };
}

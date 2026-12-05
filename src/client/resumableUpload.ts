// Uploads a file to a Cloud Storage resumable session in chunks, resuming after network drops.
// Protocol: https://cloud.google.com/storage/docs/performing-resumable-uploads

/** Must be a multiple of 256 KiB. */
export const CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_FAILURES = 3;

type Options = {
  url: string;
  file: Blob;
  onProgress: (percent: number) => void;
  /** Called on each network drop before retrying. */
  onRetry: (attempt: number) => void;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Next byte the server expects, from a 308 response's Range header ("bytes=0-1234"). */
function nextOffset(res: Response): number {
  const range = res.headers.get("Range");
  return range ? Number(range.split("-")[1]) + 1 : 0;
}

export async function uploadResumable(o: Options): Promise<void> {
  const fetchFn = o.fetchFn ?? fetch;
  const sleep = o.sleep ?? defaultSleep;
  const total = o.file.size;
  let offset = 0;
  let failures = 0;
  let needStatus = false;

  while (true) {
    if (o.signal?.aborted) throw new DOMException("Upload aborted", "AbortError");
    try {
      if (needStatus) {
        const res = await fetchFn(o.url, {
          method: "PUT",
          headers: { "Content-Range": `bytes */${total}` },
          signal: o.signal,
        });
        if (res.ok) {
          o.onProgress(100);
          return;
        }
        if (res.status !== 308) throw new Error(`Upload status check failed (${res.status})`);
        offset = nextOffset(res);
        needStatus = false;
      }

      const end = Math.min(offset + CHUNK_BYTES, total);
      const res = await fetchFn(o.url, {
        method: "PUT",
        headers: { "Content-Range": `bytes ${offset}-${end - 1}/${total}` },
        body: o.file.slice(offset, end),
        signal: o.signal,
      });
      failures = 0;
      if (res.ok) {
        o.onProgress(100);
        return;
      }
      if (res.status !== 308) throw new Error(`Upload failed (${res.status})`);
      offset = nextOffset(res);
      o.onProgress(Math.floor((offset / total) * 100));
    } catch (err) {
      if (o.signal?.aborted || (err as Error).name === "AbortError") throw err;
      // Only network errors (TypeError from fetch) are worth retrying.
      if (!(err instanceof TypeError)) throw err;
      failures++;
      if (failures >= MAX_FAILURES) throw new Error("The upload keeps failing. Check your connection and try again.");
      o.onRetry(failures);
      await sleep(1000 * 2 ** (failures - 1));
      needStatus = true;
    }
  }
}

import { describe, expect, it, vi } from "vitest";
import { uploadResumable, CHUNK_BYTES } from "../src/client/resumableUpload";

// A fake Cloud Storage resumable session: accepts chunks, answers status queries.
function fakeSession(opts: { failOnCall?: number[] } = {}) {
  let received = 0;
  let call = 0;
  const calls: string[] = [];
  const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
    call++;
    const range = (init.headers as Record<string, string>)["Content-Range"];
    calls.push(range);
    if (opts.failOnCall?.includes(call)) throw new TypeError("Failed to fetch");
    const total = Number(range.split("/")[1]);
    if (range.startsWith("bytes */")) {
      // status query
      return new Response(null, {
        status: 308,
        headers: received > 0 ? { Range: `bytes=0-${received - 1}` } : {},
      });
    }
    const [start, end] = range.replace("bytes ", "").split("/")[0].split("-").map(Number);
    expect(start).toBe(received);
    received = end + 1;
    if (received === total) return new Response("{}", { status: 200 });
    return new Response(null, { status: 308, headers: { Range: `bytes=0-${received - 1}` } });
  });
  return { fetchFn, calls, get received() { return received; } };
}

const blob = (bytes: number) => new Blob([new Uint8Array(bytes)]);

describe("resumable upload", () => {
  it("uploads in chunks and reports progress up to 100", async () => {
    const session = fakeSession();
    const progress: number[] = [];
    await uploadResumable({
      url: "https://upload",
      file: blob(CHUNK_BYTES * 2 + 10),
      onProgress: (p) => progress.push(p),
      onRetry: () => {},
      fetchFn: session.fetchFn as unknown as typeof fetch,
      sleep: async () => {},
    });
    expect(session.received).toBe(CHUNK_BYTES * 2 + 10);
    expect(progress.at(-1)).toBe(100);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });

  it("after a network drop, asks the server where it stopped and continues from there", async () => {
    const session = fakeSession({ failOnCall: [2] });
    const onRetry = vi.fn();
    await uploadResumable({
      url: "https://upload",
      file: blob(CHUNK_BYTES * 2),
      onProgress: () => {},
      onRetry,
      fetchFn: session.fetchFn as unknown as typeof fetch,
      sleep: async () => {},
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(session.calls[2]).toBe(`bytes */${CHUNK_BYTES * 2}`);
    expect(session.received).toBe(CHUNK_BYTES * 2);
  });

  it("gives up after three failures in a row", async () => {
    const session = fakeSession({ failOnCall: [1, 2, 3, 4] });
    await expect(
      uploadResumable({
        url: "https://upload",
        file: blob(10),
        onProgress: () => {},
        onRetry: () => {},
        fetchFn: session.fetchFn as unknown as typeof fetch,
        sleep: async () => {},
      }),
    ).rejects.toThrow();
  });

  it("stops when aborted", async () => {
    const session = fakeSession();
    const ac = new AbortController();
    ac.abort();
    await expect(
      uploadResumable({
        url: "https://upload",
        file: blob(10),
        onProgress: () => {},
        onRetry: () => {},
        fetchFn: session.fetchFn as unknown as typeof fetch,
        sleep: async () => {},
        signal: ac.signal,
      }),
    ).rejects.toThrow(/abort/i);
  });
});

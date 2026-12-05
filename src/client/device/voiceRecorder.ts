// Records a voice note from the microphone, stopping by itself at a time limit.

export type VoiceNote = { blob: Blob; mimeType: string; durationSec: number };

export type VoiceRecorder = {
  start(): Promise<void>;
  stop(): Promise<VoiceNote>;
  cancel(): void;
};

/** In order of preference. Safari only records audio/mp4. */
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"];

function namedError(name: "PermissionDenied" | "Unsupported", message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

export function createVoiceRecorder(opts: {
  maxSec: number;
  onTick: (sec: number) => void;
  onAutoStop: (note: VoiceNote) => void;
  /** The recording ended by itself without a note (recorder error, or nothing recorded) and no stop() call is waiting. */
  onError?: (err: Error) => void;
}): VoiceRecorder {
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let chunks: Blob[] = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  let startedAt = 0;
  let starting: Promise<void> | undefined;
  /** Set while a stop() caller waits for the recorder to hand over its data. */
  let pendingStop: { promise: Promise<VoiceNote>; resolve: (n: VoiceNote) => void; reject: (e: Error) => void } | undefined;
  // Bumped by cancel so a start() still waiting on the permission prompt knows to back out.
  let session = 0;

  function release() {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    stream?.getTracks().forEach((t) => t.stop());
    stream = undefined;
    recorder = undefined;
    chunks = [];
  }

  /** Hands a terminal failure to the stop() caller if there is one, otherwise to onError. */
  function fail(err: Error) {
    if (pendingStop) settleStop(err);
    else opts.onError?.(err);
  }

  function settleStop(result: VoiceNote | Error) {
    const waiting = pendingStop;
    pendingStop = undefined;
    if (!waiting) return;
    if (result instanceof Error) waiting.reject(result);
    else waiting.resolve(result);
  }

  /** The recorder stopped: because stop() asked, at maxSec, or by itself (mic unplugged). */
  function onRecorderStop(rec: MediaRecorder) {
    const mimeType = rec.mimeType || MIME_TYPES[0];
    const blob = new Blob(chunks, { type: mimeType });
    const durationSec = Math.min(opts.maxSec, Math.round((Date.now() - startedAt) / 100) / 10);
    const asked = pendingStop !== undefined;
    release();
    if (blob.size === 0) {
      fail(new Error("Nothing was recorded."));
      return;
    }
    const note = { blob, mimeType, durationSec };
    if (asked) settleStop(note);
    else opts.onAutoStop(note);
  }

  async function begin() {
    if (typeof MediaRecorder === "undefined" || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw namedError("Unsupported", "This browser can't record audio.");
    }
    const mimeType = MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    if (!mimeType) throw namedError("Unsupported", "This browser can't record audio.");

    const mySession = ++session;
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = (err as Error).name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        throw namedError("PermissionDenied", "Microphone is off for this site.");
      }
      throw err;
    }
    if (mySession !== session) {
      s.getTracks().forEach((t) => t.stop());
      return;
    }

    stream = s;
    chunks = [];
    try {
      const rec = new MediaRecorder(s, { mimeType });
      recorder = rec;
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => onRecorderStop(rec);
      rec.onerror = () => {
        release();
        fail(new Error("Recording failed."));
      };
      rec.start();
    } catch (err) {
      release();
      throw err;
    }
    startedAt = Date.now();
    let sec = 0;
    ticker = setInterval(() => {
      sec++;
      opts.onTick(sec);
      if (sec >= opts.maxSec) {
        clearInterval(ticker);
        ticker = undefined;
        recorder?.stop();
      }
    }, 1000);
  }

  function start(): Promise<void> {
    if (starting) return starting;
    if (recorder) return Promise.resolve();
    const p = begin();
    starting = p;
    const clear = () => {
      if (starting === p) starting = undefined;
    };
    p.then(clear, clear);
    return p;
  }

  function stop(): Promise<VoiceNote> {
    if (pendingStop) return pendingStop.promise;
    const rec = recorder;
    if (!rec) return Promise.reject(new Error("Not recording."));
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
    let resolve!: (n: VoiceNote) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<VoiceNote>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    pendingStop = { promise, resolve, reject };
    rec.stop();
    return promise;
  }

  function cancel() {
    session++;
    starting = undefined;
    release();
    settleStop(new DOMException("Recording cancelled", "AbortError"));
  }

  return { start, stop, cancel };
}

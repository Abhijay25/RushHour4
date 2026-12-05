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
}): VoiceRecorder {
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let chunks: Blob[] = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  let startedAt = 0;
  let stopping: Promise<VoiceNote> | undefined;
  let rejectStopping: ((e: Error) => void) | undefined;
  // Bumped by cancel so a start() still waiting on the permission prompt knows to back out.
  let session = 0;

  function release() {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
    stream?.getTracks().forEach((t) => t.stop());
    stream = undefined;
    recorder = undefined;
    chunks = [];
  }

  async function start() {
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
    stopping = undefined;
    chunks = [];
    const rec = new MediaRecorder(s, { mimeType });
    recorder = rec;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.start();
    startedAt = Date.now();
    let sec = 0;
    ticker = setInterval(() => {
      sec++;
      opts.onTick(sec);
      if (sec >= opts.maxSec) {
        void stop().then(opts.onAutoStop, () => {});
      }
    }, 1000);
  }

  function stop(): Promise<VoiceNote> {
    if (stopping) return stopping;
    const rec = recorder;
    if (!rec) return Promise.reject(new Error("Not recording."));
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
    const durationSec = Math.min(opts.maxSec, Math.round((Date.now() - startedAt) / 100) / 10);
    stopping = new Promise<VoiceNote>((resolve, reject) => {
      rejectStopping = reject;
      rec.onstop = () => {
        const mimeType = rec.mimeType || MIME_TYPES[0];
        const blob = new Blob(chunks, { type: mimeType });
        release();
        resolve({ blob, mimeType, durationSec });
      };
      rec.stop();
    });
    return stopping;
  }

  function cancel() {
    session++;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    release();
    if (stopping) rejectStopping?.(new DOMException("Recording cancelled", "AbortError"));
    stopping = undefined;
  }

  return { start, stop, cancel };
}

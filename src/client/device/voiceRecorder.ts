// Temporary stub until the device module lands; same signature.
export type VoiceNote = { blob: Blob; mimeType: string; durationSec: number };

export type VoiceRecorder = {
  start(): Promise<void>;
  stop(): Promise<VoiceNote>;
  cancel(): void;
};

export function createVoiceRecorder(_opts: {
  maxSec: number;
  onTick: (sec: number) => void;
  onAutoStop: (note: VoiceNote) => void;
}): VoiceRecorder {
  const unsupported = () => Object.assign(new Error("Voice notes are not available yet"), { name: "Unsupported" });
  return {
    start: () => Promise.reject(unsupported()),
    stop: () => Promise.reject(unsupported()),
    cancel: () => {},
  };
}

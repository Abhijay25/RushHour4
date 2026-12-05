// Temporary stubs until the API client lands; same signatures.
import type { VoiceNote } from "./device/voiceRecorder";
import type { Action, SelectedDraft } from "./uploadState";

export async function runUpload(_args: {
  state: SelectedDraft;
  videoFile: File;
  voice?: VoiceNote;
  dispatch: (a: Action) => void;
  signal: AbortSignal;
}): Promise<void> {
  throw new Error("runUpload is not implemented yet");
}

export async function useSampleVideo(): Promise<{ uploadId: string; durationSec: number; previewUrl: string }> {
  throw new Error("useSampleVideo is not implemented yet");
}

export async function retryCheck(_args: {
  uploadId: string;
  startSec: number;
  endSec: number;
  note: string;
  place: string;
  dispatch: (a: Action) => void;
}): Promise<void> {
  throw new Error("retryCheck is not implemented yet");
}

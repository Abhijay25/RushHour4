// Browser side of the upload flow: talks to our server and Cloud Storage, and reports to the upload reducer.

import { uploadResumable } from "./resumableUpload";
import { MAX_RETRIES, type Action, type UploadState } from "./uploadState";
import type { VoiceNote } from "./device/voiceRecorder";
import type { VideoCheck } from "../shared/types";

export type SelectedDraft = Extract<UploadState, { status: "selected" }>;

const SERVER_ERROR = "Something went wrong on our side.";
const OFFLINE_ERROR = "We couldn't reach the server. Check your connection and try again.";

type Dispatch = (a: Action) => void;
type CreateResponse = { uploadId: string; videoUploadUrl: string; voiceUploadUrl?: string };
type CheckArgs = { uploadId: string; startSec: number; endSec: number; note: string; place: string };

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as { message?: unknown };
  if (!res.ok) throw new Error(typeof data.message === "string" && data.message ? data.message : SERVER_ERROR);
  return data as T;
}

const isAbort = (err: unknown, signal?: AbortSignal) => signal?.aborted || (err as Error)?.name === "AbortError";

/** Asks the server to check the uploaded clip, then dispatches `checked` or `checkFailed`. */
async function requestCheck(a: CheckArgs, dispatch: Dispatch, signal?: AbortSignal): Promise<void> {
  try {
    const { check } = await postJson<{ check: VideoCheck }>(
      `/api/uploads/${encodeURIComponent(a.uploadId)}/complete`,
      { startSec: a.startSec, endSec: a.endSec, note: a.note, place: a.place },
      signal,
    );
    dispatch({ type: "checked", check });
  } catch (err) {
    if (isAbort(err, signal)) return;
    dispatch({ type: "checkFailed", message: err instanceof TypeError ? OFFLINE_ERROR : (err as Error).message });
  }
}

export async function runUpload(args: {
  state: SelectedDraft;
  videoFile: File;
  voice?: VoiceNote;
  dispatch: (a: Action) => void;
  signal: AbortSignal;
}): Promise<void> {
  const { state, videoFile, voice, signal } = args;
  const dispatch: Dispatch = (a) => {
    if (!signal.aborted) args.dispatch(a);
  };

  // The reducer only leaves "uploading" for "error" after MAX_RETRIES network errors in a row,
  // so count them and top up when the upload gives up for any other reason.
  let failuresInARow = 0;
  const failUpload = () => {
    for (let i = failuresInARow; i < MAX_RETRIES; i++) dispatch({ type: "networkError" });
  };

  dispatch({ type: "startUpload" });

  const videoBytes = videoFile.size;
  const totalBytes = videoBytes + (voice?.blob.size ?? 0);
  const report = (doneBytes: number) => {
    failuresInARow = 0;
    dispatch({ type: "progress", percent: totalBytes ? Math.floor((doneBytes / totalBytes) * 100) : 100 });
  };
  const onRetry = () => {
    failuresInARow++;
    dispatch({ type: "networkError" });
  };

  let uploadId: string;
  try {
    const created = await postJson<CreateResponse>(
      "/api/uploads",
      {
        video: {
          fileName: state.video.fileName,
          sizeBytes: state.video.sizeBytes,
          mimeType: state.video.mimeType,
          durationSec: state.durationSec,
        },
        ...(voice ? { voice: { mimeType: voice.mimeType, sizeBytes: voice.blob.size } } : {}),
      },
      signal,
    );
    uploadId = created.uploadId;

    await uploadResumable({
      url: created.videoUploadUrl,
      file: videoFile,
      onProgress: (p) => report((p / 100) * videoBytes),
      onRetry,
      signal,
    });

    if (voice && created.voiceUploadUrl) {
      await uploadResumable({
        url: created.voiceUploadUrl,
        file: voice.blob,
        onProgress: (p) => report(videoBytes + (p / 100) * voice.blob.size),
        onRetry,
        signal,
      });
    }
  } catch (err) {
    if (isAbort(err, signal)) return;
    failUpload();
    return;
  }

  dispatch({ type: "uploaded", uploadId });
  await requestCheck(
    { uploadId, startSec: state.trim.startSec, endSec: state.trim.endSec, note: state.note, place: state.place },
    dispatch,
    signal,
  );
}

export async function useSampleVideo(): Promise<{ uploadId: string; durationSec: number; previewUrl: string }> {
  const { uploadId, durationSec } = await postJson<{ uploadId: string; durationSec: number }>("/api/uploads/sample", {});
  return { uploadId, durationSec, previewUrl: "/sample.mp4" };
}

export async function retryCheck(args: {
  uploadId: string;
  startSec: number;
  endSec: number;
  note: string;
  place: string;
  dispatch: (a: Action) => void;
  signal?: AbortSignal;
}): Promise<void> {
  await requestCheck(args, args.dispatch, args.signal);
}

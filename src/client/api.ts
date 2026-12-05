// Browser side of the upload flow: talks to our server and Cloud Storage, and reports to the upload reducer.

import { RetriesExhaustedError, uploadResumable } from "./resumableUpload";
import { MAX_RETRIES, type Action, type LatLng, type UploadState } from "./uploadState";
import type { VoiceNote } from "./device/voiceRecorder";
import { checkDuration, checkKeptRange, checkSize, checkVideoType, firstFailure } from "../shared/validation";
import { toVideoCheck } from "../shared/videoCheck";

export type SelectedDraft = Extract<UploadState, { status: "selected" }>;

const SERVER_ERROR = "Something went wrong on our side.";
const OFFLINE_ERROR = "We couldn't reach the server. Check your connection and try again.";

type Dispatch = (a: Action) => void;
type CheckArgs = { uploadId: string; startSec: number; endSec: number; note: string; place: string; placeLatLng?: LatLng };

/** Our server answered, but with an error or an answer we can't use. */
class ServerError extends Error {}

async function postJson(url: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal,
  });
  const parsed: unknown = await res.json().catch(() => null);
  const data = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  if (!res.ok) throw new ServerError(typeof data.message === "string" && data.message ? data.message : SERVER_ERROR);
  return data;
}

const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

const isAbort = (err: unknown, signal?: AbortSignal) => signal?.aborted || (err as Error)?.name === "AbortError";

/** Asks the server to check the uploaded clip, then dispatches `checked` or `checkFailed`. */
async function requestCheck(a: CheckArgs, dispatch: Dispatch, signal?: AbortSignal): Promise<void> {
  try {
    const data = await postJson(
      `/api/uploads/${encodeURIComponent(a.uploadId)}/complete`,
      {
        startSec: a.startSec,
        endSec: a.endSec,
        note: a.note,
        place: a.placeLatLng ? { label: a.place, ...a.placeLatLng } : a.place,
      },
      signal,
    );
    const check = toVideoCheck(data.check);
    if (!check) throw new ServerError(SERVER_ERROR);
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
  const { state, videoFile, signal } = args;
  const voice = args.voice && args.voice.blob.size > 0 ? args.voice : undefined;
  const dispatch: Dispatch = (a) => {
    if (!signal.aborted) args.dispatch(a);
  };

  // The reducer ignores startUpload for a draft that fails these, so don't transfer anything either.
  const local = firstFailure(
    checkVideoType(state.video.mimeType),
    checkSize(state.video.sizeBytes),
    checkDuration(state.durationSec),
    checkKeptRange(state.trim.startSec, state.trim.endSec),
  );
  if (state.trimError || !local.ok) return;

  // The reducer only leaves "uploading" for "error" after MAX_RETRIES network errors in a row,
  // so count them and top up when the connection gives out.
  let failuresInARow = 0;
  const failUpload = (err: unknown) => {
    if (err instanceof TypeError || err instanceof RetriesExhaustedError) {
      for (let i = failuresInARow; i < MAX_RETRIES; i++) dispatch({ type: "networkError" });
    } else {
      dispatch({ type: "uploadFailed", message: err instanceof ServerError ? err.message : SERVER_ERROR });
    }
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
    const created = await postJson(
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
    const { videoUploadUrl, voiceUploadUrl } = created;
    if (!isText(created.uploadId) || !isText(videoUploadUrl) || (voice && !isText(voiceUploadUrl))) {
      throw new ServerError(SERVER_ERROR);
    }
    uploadId = created.uploadId;

    await uploadResumable({
      url: videoUploadUrl,
      file: videoFile,
      onProgress: (p) => report((p / 100) * videoBytes),
      onRetry,
      signal,
    });

    if (voice && isText(voiceUploadUrl)) {
      await uploadResumable({
        url: voiceUploadUrl,
        file: voice.blob,
        onProgress: (p) => report(videoBytes + (p / 100) * voice.blob.size),
        onRetry,
        signal,
      });
    }
  } catch (err) {
    if (isAbort(err, signal)) return;
    failUpload(err);
    return;
  }

  dispatch({ type: "uploaded", uploadId });
  await requestCheck(
    {
      uploadId,
      startSec: state.trim.startSec,
      endSec: state.trim.endSec,
      note: state.note,
      place: state.place,
      placeLatLng: state.placeLatLng,
    },
    dispatch,
    signal,
  );
}

export async function useSampleVideo(): Promise<{ uploadId: string; durationSec: number; previewUrl: string }> {
  const { uploadId, durationSec } = await postJson("/api/uploads/sample", {});
  if (!isText(uploadId) || typeof durationSec !== "number") throw new ServerError(SERVER_ERROR);
  return { uploadId, durationSec, previewUrl: "/sample.mp4" };
}

export async function retryCheck(args: {
  uploadId: string;
  startSec: number;
  endSec: number;
  note: string;
  place: string;
  placeLatLng?: LatLng;
  dispatch: (a: Action) => void;
  signal?: AbortSignal;
}): Promise<void> {
  await requestCheck(args, args.dispatch, args.signal);
}

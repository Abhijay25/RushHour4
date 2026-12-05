import { checkDuration, checkKeptRange, checkSize, checkVideoType, firstFailure, LIMITS } from "../shared/validation";
import type { VideoCheck, VideoMeta, VoiceMeta } from "../shared/types";

export const MAX_RETRIES = 3;

/** Where a picked place is: its coordinates and postal code ("" when it has none). */
export type PlacePin = { postal: string; lat: number; lng: number };

type Draft = {
  video: VideoMeta;
  durationSec: number;
  trim: { startSec: number; endSec: number };
  trimError?: string;
  note: string;
  place: string;
  /** Set when the place was picked from the suggestions or the phone's location; typing clears it. */
  placePin?: PlacePin;
  voice?: VoiceMeta;
  /** Set when the video is already stored (the sample), so there is nothing to upload. */
  uploadId?: string;
};

export type UploadState =
  | { status: "idle" }
  | ({ status: "selected" } & Draft)
  | ({ status: "uploading"; percent: number; retrying: boolean; failures: number } & Draft)
  | ({ status: "checking"; uploadId: string } & Partial<Draft>)
  | ({ status: "ready"; uploadId: string; check?: VideoCheck } & Partial<Draft>)
  | ({ status: "rejected"; reason: string; canOverride: boolean; uploadId?: string; check?: VideoCheck } & Partial<Draft>)
  | ({ status: "error"; message: string; retryable: boolean; uploaded: boolean; uploadId?: string } & Partial<Draft>);

export type Action =
  | { type: "select"; video: VideoMeta; durationSec: number }
  | { type: "selectSample"; uploadId: string; durationSec: number; video: VideoMeta }
  | { type: "setTrim"; startSec: number; endSec: number }
  | { type: "setNote"; note: string }
  | { type: "setPlace"; place: string }
  | { type: "pickPlace"; label: string; postal: string; lat: number; lng: number }
  | { type: "setVoice"; voice: VoiceMeta | undefined }
  | { type: "startUpload" }
  | { type: "progress"; percent: number }
  | { type: "networkError" }
  | { type: "uploadFailed"; message: string }
  | { type: "uploaded"; uploadId: string }
  | { type: "checked"; check: VideoCheck }
  | { type: "checkFailed"; message: string }
  | { type: "uploadAnyway" }
  | { type: "retry" }
  | { type: "cancel" };

export type SelectedDraft = Extract<UploadState, { status: "selected" }>;

export const initialState: UploadState = { status: "idle" };

function draftOf(s: UploadState): Partial<Draft> {
  if (s.status === "idle") return {};
  const { video, durationSec, trim, note, place, placePin, voice } = s as Partial<Draft>;
  return { video, durationSec, trim, note, place, placePin, voice };
}

export function reduce(s: UploadState, a: Action): UploadState {
  if (a.type === "cancel") return initialState;

  switch (s.status) {
    case "idle":
    case "rejected":
    case "error":
    case "ready": {
      if (a.type === "select") {
        const failure = firstFailure(checkVideoType(a.video.mimeType), checkSize(a.video.sizeBytes), checkDuration(a.durationSec));
        if (!failure.ok) return { status: "rejected", reason: failure.message, canOverride: false };
        return {
          status: "selected",
          video: a.video,
          durationSec: a.durationSec,
          trim: { startSec: 0, endSec: Math.min(a.durationSec, LIMITS.maxKeptSec) },
          note: "",
          place: "",
        };
      }
      if (a.type === "selectSample") {
        return {
          status: "selected",
          uploadId: a.uploadId,
          video: a.video,
          durationSec: a.durationSec,
          trim: { startSec: 0, endSec: Math.min(a.durationSec, LIMITS.maxKeptSec) },
          note: "",
          place: "",
        };
      }
      if (s.status === "rejected" && a.type === "uploadAnyway" && s.canOverride && s.uploadId) {
        return { ...draftOf(s), status: "ready", uploadId: s.uploadId };
      }
      if (s.status === "error" && a.type === "retry" && s.retryable) {
        if (s.uploaded && s.uploadId) return { ...draftOf(s), status: "checking", uploadId: s.uploadId };
        const d = draftOf(s) as Draft;
        if (d.video) return { ...d, status: "selected" };
      }
      return s;
    }

    case "selected": {
      switch (a.type) {
        case "setTrim": {
          const c = checkKeptRange(a.startSec, a.endSec);
          return { ...s, trim: { startSec: a.startSec, endSec: a.endSec }, trimError: c.ok ? undefined : c.message };
        }
        case "setNote":
          return { ...s, note: a.note.slice(0, LIMITS.maxNoteChars) };
        case "setPlace":
          return { ...s, place: a.place.slice(0, 200), placePin: undefined };
        case "pickPlace":
          return { ...s, place: a.label.slice(0, 200), placePin: { postal: a.postal, lat: a.lat, lng: a.lng } };
        case "setVoice":
          return { ...s, voice: a.voice };
        case "startUpload":
          if (s.trimError) return s;
          if (s.uploadId) return { ...draftOf(s), status: "checking", uploadId: s.uploadId };
          return { ...s, status: "uploading", percent: 0, retrying: false, failures: 0 };
        default:
          return s;
      }
    }

    case "uploading": {
      switch (a.type) {
        case "progress":
          return { ...s, percent: Math.max(s.percent, Math.min(100, a.percent)), retrying: false, failures: 0 };
        case "networkError": {
          const failures = s.failures + 1;
          if (failures >= MAX_RETRIES) {
            return {
              ...draftOf(s),
              status: "error",
              message: "The upload keeps failing. Check your connection and try again.",
              retryable: true,
              uploaded: false,
            };
          }
          return { ...s, retrying: true, failures };
        }
        case "uploadFailed":
          return { ...draftOf(s), status: "error", message: a.message, retryable: true, uploaded: false };
        case "uploaded":
          return { ...draftOf(s), status: "checking", uploadId: a.uploadId };
        default:
          return s;
      }
    }

    case "checking": {
      switch (a.type) {
        case "checked":
          if (a.check.ok) return { ...draftOf(s), status: "ready", uploadId: s.uploadId, check: a.check };
          return {
            ...draftOf(s),
            status: "rejected",
            uploadId: s.uploadId,
            reason: a.check.problems[0] ?? "This clip may not show a junction clearly.",
            canOverride: true,
            check: a.check,
          };
        case "checkFailed":
          return { ...draftOf(s), status: "error", message: a.message, retryable: true, uploaded: true, uploadId: s.uploadId };
        default:
          return s;
      }
    }
  }
}

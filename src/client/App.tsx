import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { checkVideoType } from "../shared/validation";
import { retryCheck, runUpload, useSampleVideo } from "./api";
import { getVideoMeta } from "./device/videoMeta";
import type { VoiceNote } from "./device/voiceRecorder";
import {
  CheckingScreen,
  ClipScreen,
  ErrorScreen,
  ReadyScreen,
  RejectedScreen,
  StartScreen,
  UploadingScreen,
} from "./ui/Screens";
import { DiagnosisScreen } from "./ui/DiagnosisScreen";
import { initialState, reduce, type Action, type UploadState } from "./uploadState";

const SAMPLE_VIDEO = { fileName: "Sample video", mimeType: "video/mp4", sizeBytes: 0 };
const CHECK_FAILED = "Something went wrong on our side.";

type Media = { src?: string; poster?: string };

export function App({ initial = initialState }: { initial?: UploadState }) {
  const [state, rawDispatch] = useReducer(reduce, initial);
  const [file, setFile] = useState<File | null>(null);
  const [media, setMedia] = useState<Media>({});
  const [voice, setVoice] = useState<VoiceNote | undefined>();
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleFailed, setSampleFailed] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);

  // Each pick, sample or cancel starts a new run; late results from an older run are dropped.
  const run = useRef(0);
  const abort = useRef<AbortController | null>(null);

  const newRun = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    return ++run.current;
  }, []);
  const dispatchFor = useCallback(
    (id: number) => (a: Action) => {
      if (run.current === id) rawDispatch(a);
    },
    [],
  );

  // Object URLs for a picked file live until the next pick or cancel.
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setMedia((m) => ({ ...m, src: url }));
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const reset = () => {
    newRun();
    setFile(null);
    setMedia({});
    setVoice(undefined);
    setSampleFailed(false);
    setDiagnosing(false);
  };

  const cancel = () => {
    reset();
    rawDispatch({ type: "cancel" });
  };

  const pick = async (f: File) => {
    reset();
    const id = run.current;
    const dispatch = dispatchFor(id);
    const video = { fileName: f.name, mimeType: f.type, sizeBytes: f.size };
    if (!checkVideoType(f.type).ok) return dispatch({ type: "select", video, durationSec: 0 });
    try {
      const meta = await getVideoMeta(f);
      if (run.current !== id) return;
      setFile(f);
      setMedia({ poster: meta.posterUrl });
      dispatch({ type: "select", video, durationSec: meta.durationSec });
    } catch {
      // The browser can't read it as a video, so treat it as not a video.
      dispatch({ type: "select", video: { ...video, mimeType: "" }, durationSec: 0 });
    }
  };

  const sample = async () => {
    reset();
    const id = run.current;
    setSampleBusy(true);
    try {
      const s = await useSampleVideo();
      if (run.current !== id) return;
      setMedia({ src: s.previewUrl });
      rawDispatch({ type: "selectSample", uploadId: s.uploadId, durationSec: s.durationSec, video: SAMPLE_VIDEO });
    } catch {
      if (run.current === id) setSampleFailed(true);
    } finally {
      setSampleBusy(false);
    }
  };

  type CheckInput = {
    trim?: { startSec: number; endSec: number };
    durationSec?: number;
    note?: string;
    place?: string;
    placePin?: { postal: string; lat: number; lng: number };
  };

  const check = (id: number, uploadId: string, s: CheckInput) => {
    const dispatch = dispatchFor(id);
    const controller = new AbortController();
    abort.current = controller;
    retryCheck({
      uploadId,
      startSec: s.trim?.startSec ?? 0,
      endSec: s.trim?.endSec ?? s.durationSec ?? 0,
      note: s.note ?? "",
      place: s.place ?? "",
      placePin: s.placePin,
      dispatch,
      signal: controller.signal,
    }).catch(() => {
      if (!controller.signal.aborted) dispatch({ type: "checkFailed", message: CHECK_FAILED });
    });
  };

  const upload = () => {
    if (state.status !== "selected" || state.trimError) return;
    const id = newRun();
    rawDispatch({ type: "startUpload" });
    if (state.uploadId) return check(id, state.uploadId, state);
    if (!file) return;
    const controller = new AbortController();
    abort.current = controller;
    runUpload({ state, videoFile: file, voice, dispatch: dispatchFor(id), signal: controller.signal }).catch((e) => {
      if (!controller.signal.aborted) console.error("Upload failed", e);
    });
  };

  const retry = () => {
    if (state.status !== "error") return;
    const id = newRun();
    rawDispatch({ type: "retry" });
    if (state.uploaded && state.uploadId) check(id, state.uploadId, state);
  };

  const onVoice = (v: VoiceNote | undefined) => {
    setVoice(v);
    rawDispatch({
      type: "setVoice",
      voice: v && { mimeType: v.mimeType, sizeBytes: v.blob.size, durationSec: v.durationSec },
    });
  };

  return (
    <div className="app">
      {(() => {
        switch (state.status) {
          case "idle":
            return <StartScreen sampleBusy={sampleBusy} sampleFailed={sampleFailed} onPick={pick} onSample={sample} />;
          case "selected":
            return (
              <ClipScreen
                s={state}
                dispatch={rawDispatch}
                media={media}
                voice={voice}
                onVoice={onVoice}
                onUpload={upload}
                onCancel={cancel}
              />
            );
          case "uploading":
            return <UploadingScreen s={state} poster={media.poster} onCancel={cancel} />;
          case "checking":
            return <CheckingScreen s={state} poster={media.poster} onCancel={cancel} />;
          case "ready":
            return diagnosing ? (
              <DiagnosisScreen
                key={state.uploadId}
                uploadId={state.uploadId}
                videoSrc={media.src}
                poster={media.poster}
                startSec={state.trim?.startSec ?? 0}
                clip={state}
                onBack={() => setDiagnosing(false)}
                onStartOver={cancel}
              />
            ) : (
              <ReadyScreen s={state} media={media} onContinue={() => setDiagnosing(true)} onStartOver={cancel} />
            );
          case "rejected":
            return state.canOverride ? (
              <RejectedScreen s={state} media={media} dispatch={(a) => (a.type === "cancel" ? cancel() : rawDispatch(a))} />
            ) : (
              <StartScreen
                problem={state.reason}
                sampleBusy={sampleBusy}
                sampleFailed={sampleFailed}
                onPick={pick}
                onSample={sample}
              />
            );
          case "error":
            return <ErrorScreen s={state} media={media} onRetry={retry} onStartOver={cancel} />;
        }
      })()}
    </div>
  );
}

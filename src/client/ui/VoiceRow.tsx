import { useEffect, useRef, useState } from "react";
import { LIMITS } from "../../shared/validation";
import { createVoiceRecorder, type VoiceNote, type VoiceRecorder } from "../device/voiceRecorder";
import { clock } from "./trim";

type Props = {
  note: VoiceNote | undefined;
  onSaved: (note: VoiceNote) => void;
  onDelete: () => void;
};

type Mode = "idle" | "starting" | "recording" | "denied" | "unsupported";

export function VoiceRow({ note, onSaved, onDelete }: Props) {
  const [mode, setMode] = useState<Mode>("idle");
  const [sec, setSec] = useState(0);
  const [failed, setFailed] = useState(false);
  const recorder = useRef<VoiceRecorder | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(
    () => () => {
      recorder.current?.cancel();
      audio.current?.pause();
    },
    [],
  );

  const start = async () => {
    // One recorder at a time: a second tap while the mic prompt is open would leave the first stream on.
    if (recorder.current) return;
    const r = createVoiceRecorder({
      maxSec: LIMITS.maxVoiceSec,
      onTick: setSec,
      onAutoStop: (n) => {
        recorder.current = null;
        setMode("idle");
        onSaved(n);
      },
      onError: () => {
        if (recorder.current !== r) return;
        recorder.current = null;
        setMode("idle");
        setFailed(true);
      },
    });
    recorder.current = r;
    setSec(0);
    setFailed(false);
    setMode("starting");
    try {
      await r.start();
      if (recorder.current === r) setMode("recording");
    } catch (e) {
      if (recorder.current !== r) return;
      recorder.current = null;
      setMode((e as Error).name === "PermissionDenied" ? "denied" : "unsupported");
    }
  };

  const stop = async () => {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    setMode("idle");
    try {
      onSaved(await r.stop());
    } catch {
      setFailed(true);
    }
  };

  const play = () => {
    if (!note) return;
    audio.current?.pause();
    const url = URL.createObjectURL(note.blob);
    const a = new Audio(url);
    a.onended = () => URL.revokeObjectURL(url);
    audio.current = a;
    void a.play().catch(() => URL.revokeObjectURL(url));
  };

  if (mode === "denied") return <div className="hint">Microphone is off for this site. Type your note instead.</div>;
  if (mode === "unsupported") return null;

  if (note) {
    return (
      <div className="voice">
        <button type="button" className="round" aria-label="Play voice note" onClick={play}>
          &#9654;
        </button>
        <div className="grow">
          <div className="wave" />
          <div className="timer">Voice note · {clock(note.durationSec)}</div>
        </div>
        <button
          type="button"
          className="round"
          aria-label="Delete voice note"
          onClick={() => {
            audio.current?.pause();
            onDelete();
          }}
        >
          &#128465;
        </button>
      </div>
    );
  }

  if (mode === "recording") {
    return (
      <div className="voice" aria-live="polite">
        <button type="button" className="round rec" aria-label="Stop recording" onClick={stop}>
          &#9632;
        </button>
        <div className="grow">
          <b>
            <span className="dot" />
            Recording
          </b>
          <div className="timer">
            {clock(sec)} / {clock(LIMITS.maxVoiceSec)}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className="voice"
        aria-label="Record a voice note"
        aria-disabled={mode === "starting"}
        onClick={() => mode !== "starting" && void start()}
      >
        <span className="round" aria-hidden="true">
          &#127908;
        </span>
        <span className="grow">
          <b>Or say it</b>
          <br />
          <span className="hint">Tap to record, up to 2 minutes</span>
        </span>
      </button>
      {failed && <div className="hint err">The recording stopped. Try again, or type your note.</div>}
    </>
  );
}

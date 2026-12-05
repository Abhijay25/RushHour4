import { useEffect, useRef, useState, type ReactNode } from "react";
import { LIMITS } from "../../shared/validation";
import type { VoiceNote } from "../device/voiceRecorder";
import { MAX_RETRIES, type Action, type UploadState } from "../uploadState";
import { clock, megabytes } from "./trim";
import { TrimSlider } from "./TrimSlider";
import { VoiceRow } from "./VoiceRow";

type Of<S extends UploadState["status"]> = Extract<UploadState, { status: S }>;
type Dispatch = (a: Action) => void;
export type ClipInfo = Partial<Pick<Of<"selected">, "video" | "trim" | "place" | "voice">>;

export const VIDEO_ACCEPT = "video/mp4,video/quicktime,video/webm,video/*";

export function Screen({ title, onCancel, cancelLabel, children, bar }: {
  title: string;
  onCancel?: () => void;
  cancelLabel?: string;
  children: ReactNode;
  bar: ReactNode;
}) {
  return (
    <section className="screen">
      <header className="topbar">
        <h1>{title}</h1>
        {onCancel && (
          <button type="button" className="textbtn" aria-label={cancelLabel} onClick={onCancel}>
            Cancel
          </button>
        )}
      </header>
      {children}
      <div className="bar">{bar}</div>
    </section>
  );
}

export function Sheet({ title, keep, discard, onKeep, onDiscard }: {
  title: string;
  keep: string;
  discard: string;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="scrim" onClick={onKeep}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-t" onClick={(e) => e.stopPropagation()}>
        <h2 id="sheet-t">{title}</h2>
        <button type="button" className="main" autoFocus onClick={onKeep}>
          {keep}
        </button>
        <button type="button" className="second danger" onClick={onDiscard}>
          {discard}
        </button>
      </div>
    </div>
  );
}

export function ClipRow({ s, poster }: { s: ClipInfo; poster?: string }) {
  const trim = s.trim ? `${clock(s.trim.startSec)} to ${clock(s.trim.endSec)}` : "";
  const extra = s.voice ? `${trim} · voice note` : trim;
  return (
    <div className="clip">
      <div className="thumb" style={poster ? { backgroundImage: `url(${poster})`, backgroundSize: "cover" } : undefined} />
      <div style={{ minWidth: 0 }}>
        <div className="t">{s.place || s.video?.fileName || "Your clip"}</div>
        <div className="hint">{extra}</div>
      </div>
    </div>
  );
}

// 1. idle, and local rejections (rejected with canOverride false)
export function StartScreen({ problem, sampleBusy, sampleFailed, onPick, onSample }: {
  problem?: string;
  sampleBusy: boolean;
  sampleFailed: boolean;
  onPick: (file: File) => void;
  onSample: () => void;
}) {
  return (
    <Screen
      title="RushHour4"
      bar={
        <>
          {problem && (
            <div className="card err" role="alert">
              {problem}
            </div>
          )}
          {sampleFailed && <div className="why">Couldn't load the sample video. Try again.</div>}
          <button type="button" className="second" aria-disabled={sampleBusy} onClick={() => !sampleBusy && onSample()}>
            Try our sample video
          </button>
          <label className="main">
            Film or pick a video
            <input
              type="file"
              className="sr"
              accept={VIDEO_ACCEPT}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) onPick(f);
              }}
            />
          </label>
        </>
      }
    >
      <div className="scroll intro">
        <p>Film the junction that jams every day. We'll check the clip is usable.</p>
      </div>
    </Screen>
  );
}

// 2. selected
export function ClipScreen({ s, dispatch, media, voice, onVoice, onUpload, onCancel }: {
  s: Of<"selected">;
  dispatch: Dispatch;
  media: { src?: string; poster?: string };
  voice: VoiceNote | undefined;
  onVoice: (v: VoiceNote | undefined) => void;
  onUpload: () => void;
  onCancel: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const kept = s.trim.endSec - s.trim.startSec;
  const tooLong = kept > LIMITS.maxKeptSec;
  const why = tooLong ? "Keep 10 minutes or less to upload." : s.trimError;
  const dirty = s.note.trim() !== "" || s.place.trim() !== "" || !!voice;

  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (!v.paused) return v.pause();
    if (v.currentTime < s.trim.startSec || v.currentTime >= s.trim.endSec) v.currentTime = s.trim.startSec;
    void v.play().catch(() => setPlaying(false));
  };

  const size = s.video.sizeBytes > 0 ? ` · ${megabytes(s.video.sizeBytes)}` : "";
  return (
    <Screen
      title="Your clip"
      cancelLabel="Cancel and pick another video"
      onCancel={() => (dirty ? setConfirm(true) : onCancel())}
      bar={
        <>
          {why && <div className="why">{why}</div>}
          <button type="button" className="main" aria-disabled={!!why} onClick={() => !why && onUpload()}>
            Upload
          </button>
        </>
      }
    >
      <div className="scroll">
        <div className="preview" aria-label={`Video preview, ${clock(s.durationSec)}`}>
          {media.src || media.poster ? (
            <video
              ref={video}
              src={media.src}
              poster={media.poster}
              playsInline
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={(e) => {
                if (e.currentTarget.currentTime >= s.trim.endSec) e.currentTarget.pause();
              }}
            />
          ) : (
            <div className="road" />
          )}
          {media.src && (
            <button type="button" className="play" aria-label={playing ? "Pause preview" : "Play preview"} onClick={togglePlay}>
              {playing ? "❚❚" : "▶"}
            </button>
          )}
          <span className="meta">
            {clock(s.durationSec)}
            {size}
          </span>
        </div>

        <TrimSlider
          durationSec={s.durationSec}
          trim={s.trim}
          tooLong={tooLong}
          onChange={(t) => dispatch({ type: "setTrim", ...t })}
        />

        <div className="field">
          <label className="label" htmlFor="place">
            Place <small>optional</small>
          </label>
          <input
            className="input"
            id="place"
            value={s.place}
            placeholder="Road names or a landmark"
            autoComplete="off"
            enterKeyHint="next"
            onChange={(e) => dispatch({ type: "setPlace", place: e.currentTarget.value })}
          />
        </div>

        <div className="field">
          <label className="label" htmlFor="note">
            What happens here? <small>optional</small>
          </label>
          <textarea
            className="textarea"
            id="note"
            value={s.note}
            placeholder="When does it jam, and which lane backs up?"
            onChange={(e) => dispatch({ type: "setNote", note: e.currentTarget.value })}
          />
          {s.uploadId ? (
            <div className="hint">Voice notes work with your own video.</div>
          ) : (
            <VoiceRow note={voice} onSaved={onVoice} onDelete={() => onVoice(undefined)} />
          )}
        </div>
      </div>
      {confirm && (
        <Sheet
          title="Discard this clip?"
          keep="Keep editing"
          discard="Discard"
          onKeep={() => setConfirm(false)}
          onDiscard={onCancel}
        />
      )}
    </Screen>
  );
}

/** Seconds left, once there are at least 3 seconds of progress samples. */
function useEta(percent: number, paused: boolean): number | undefined {
  const first = useRef<{ t: number; p: number } | null>(null);
  const [eta, setEta] = useState<number | undefined>();
  useEffect(() => {
    if (paused) {
      first.current = null;
      setEta(undefined);
      return;
    }
    const now = Date.now();
    if (!first.current) first.current = { t: now, p: percent };
    const dt = (now - first.current.t) / 1000;
    const dp = percent - first.current.p;
    setEta(dt >= 3 && dp > 0 ? ((100 - percent) * dt) / dp : undefined);
  }, [percent, paused]);
  return eta;
}

// 3. uploading
export function UploadingScreen({ s, poster, onCancel }: { s: Of<"uploading">; poster?: string; onCancel: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const pct = Math.floor(s.percent);
  const eta = useEta(s.percent, s.retrying);
  const total = s.video.sizeBytes;
  const done = (total * s.percent) / 100;
  const left = s.retrying ? "paused" : eta === undefined ? "" : `about ${eta < 60 ? `${Math.max(1, Math.round(eta))}s` : `${Math.round(eta / 60)} min`} left`;
  return (
    <Screen
      title="Uploading"
      bar={
        <button type="button" className="second" onClick={() => (s.percent >= 90 ? setConfirm(true) : onCancel())}>
          Cancel upload
        </button>
      }
    >
      <div className="up">
        <ClipRow s={s} poster={poster} />
        <div aria-live="polite">
          <p className="big">{pct}%</p>
          <div className="hint">{s.retrying ? "Waiting for signal." : "Keep this page open."}</div>
        </div>
        <div>
          <div className="track" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className={s.retrying ? "fill paused" : "fill"} style={{ width: `${pct}%` }} />
          </div>
          <div className="nums">
            <span>{total > 0 ? `${Math.round(done / 1024 ** 2)} of ${megabytes(total)}` : ""}</span>
            <span>{left}</span>
          </div>
        </div>
        {s.retrying && (
          <div className="banner" role="status">
            <span className="spin" aria-hidden="true" />
            <div>
              <b>Connection lost, retrying...</b>
              <div className="hint">
                Try {s.failures + 1} of {MAX_RETRIES}. It picks up from {pct}%, nothing is lost.
              </div>
            </div>
          </div>
        )}
      </div>
      {confirm && (
        <Sheet
          title="Cancel upload?"
          keep="Keep uploading"
          discard="Cancel upload"
          onKeep={() => setConfirm(false)}
          onDiscard={onCancel}
        />
      )}
    </Screen>
  );
}

// 4. checking
export function CheckingScreen({ s, poster, onCancel }: { s: Of<"checking">; poster?: string; onCancel: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 20_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <Screen
      title="Checking"
      bar={
        <button type="button" className="second" onClick={onCancel}>
          Cancel
        </button>
      }
    >
      <div className="up">
        <ClipRow s={s} poster={poster} />
        <div className="scan" aria-hidden="true" />
        <div aria-live="polite">
          <p className="big">Checking the video...</p>
          <div className="hint">Gemini is looking for the junction and the traffic. This takes up to 20 seconds.</div>
          {slow && <div className="hint">Taking longer than usual.</div>}
        </div>
      </div>
    </Screen>
  );
}

function CheckRow({ ok, icon, label, yes }: { ok: boolean; icon: string; label: string; yes: string }) {
  return (
    <li className={ok ? "row" : "row no"}>
      <span className="ico" aria-hidden="true">
        {icon}
      </span>
      {label}: {ok ? yes : "No"}
    </li>
  );
}

// 5. ready
export function ReadyScreen({ s, onContinue, onStartOver }: { s: Of<"ready">; onContinue: () => void; onStartOver: () => void }) {
  const c = s.check;
  const junction = c?.junctionType.trim() ?? "";
  return (
    <Screen
      title="Looks good"
      bar={
        <>
          <button type="button" className="main" onClick={onContinue}>
            See why it jams
          </button>
          <button type="button" className="textbtn" onClick={onStartOver}>
            Check another video
          </button>
        </>
      }
    >
      <div className="scroll">
        <div className="status go" aria-hidden="true">
          &#10003;
        </div>
        {c ? (
          <>
            <ul className="card checks">
              <CheckRow ok={junction !== ""} icon="&#10010;" label="Junction" yes={junction} />
              <CheckRow ok={c.trafficVisible} icon="&#128663;" label="Traffic" yes="clearly visible" />
              <CheckRow ok={c.cameraStable} icon="&#127909;" label="Camera" yes="steady" />
            </ul>
            <p>{readySummary(junction, c.trafficVisible)}</p>
          </>
        ) : (
          <div className="card wait">You chose to use this clip anyway. Results may be less accurate.</div>
        )}
      </div>
    </Screen>
  );
}

function readySummary(junction: string, traffic: boolean): string {
  const parts = [junction ? `a ${junction} junction` : "", traffic ? "traffic clearly visible" : ""].filter(Boolean);
  return parts.length ? `Looks good: ${parts.join(", ")}.` : "Looks good.";
}

/** "The camera moves a lot. Rest the phone on the railing." -> reason and tip */
function splitProblem(p: string): [string, string] {
  const m = /^(.+?[.!?])\s+(.+)$/.exec(p.trim());
  return m ? [m[1], m[2]] : [p, ""];
}

// 6. rejected by Gemini (canOverride)
export function RejectedScreen({ s, dispatch }: { s: Of<"rejected">; dispatch: Dispatch }) {
  const problems = s.check?.problems.length ? s.check.problems : [s.reason];
  return (
    <Screen
      title="This clip may not work"
      bar={
        <>
          <button type="button" className="main" onClick={() => dispatch({ type: "cancel" })}>
            Pick another video
          </button>
          <button type="button" className="textbtn" onClick={() => dispatch({ type: "uploadAnyway" })}>
            Upload anyway
          </button>
        </>
      }
    >
      <div className="scroll">
        <div className="status wait" aria-hidden="true">
          !
        </div>
        <ul className="card problems">
          {problems.map((p) => {
            const [reason, tip] = splitProblem(p);
            return (
              <li key={p}>
                <b>{reason}</b>
                {tip && <div className="hint">{tip}</div>}
              </li>
            );
          })}
        </ul>
      </div>
    </Screen>
  );
}

// 7. error
export function ErrorScreen({ s, onRetry, onStartOver }: { s: Of<"error">; onRetry: () => void; onStartOver: () => void }) {
  return (
    <Screen
      title="Something went wrong on our side."
      bar={
        s.retryable ? (
          <>
            <button type="button" className="main" onClick={onRetry}>
              Try again
            </button>
            <button type="button" className="textbtn" onClick={onStartOver}>
              Start over
            </button>
          </>
        ) : (
          <button type="button" className="main" onClick={onStartOver}>
            Start over
          </button>
        )
      }
    >
      <div className="scroll">
        <div className="status stop" aria-hidden="true">
          &#10005;
        </div>
        <p>
          {s.uploaded
            ? "Your video is saved, so you won't need to upload it again."
            : "The upload didn't finish. Check your signal and try again."}
        </p>
      </div>
    </Screen>
  );
}

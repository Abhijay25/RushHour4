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

export function Screen({ title, onCancel, cancelLabel, back, children, bar }: {
  title: string;
  onCancel?: () => void;
  cancelLabel?: string;
  /** Shows "Back" instead of "Cancel" on the left. */
  back?: boolean;
  children: ReactNode;
  bar: ReactNode;
}) {
  return (
    <section className="screen">
      <header className="topbar">
        <div className="side">
          {onCancel && (
            <button type="button" className="textbtn" aria-label={cancelLabel ?? (back ? "Back" : undefined)} onClick={onCancel}>
              {back ? "\u2039 Back" : "Cancel"}
            </button>
          )}
        </div>
        <h1>{title}</h1>
        <div className="side r" />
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
      <div className="grow">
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
          <label className="main">
            <span aria-hidden="true">&#127909;</span> Film or pick a video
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
          <button type="button" className="textbtn accent" aria-disabled={sampleBusy} onClick={() => !sampleBusy && onSample()}>
            Try our sample video
          </button>
        </>
      }
    >
      <div className="scroll">
        <Hero />
        <div className="field">
          <h2 className="h2">Show us the junction that jams</h2>
          <p className="lead">Film it for 30 seconds or more. We find out why it jams and share it with the planners who can fix it.</p>
        </div>
        <ol className="steps">
          <li>
            <b>1</b>
            <span>Film from a bridge or a pavement, phone held still</span>
          </li>
          <li>
            <b>2</b>
            <span>Say where it is</span>
          </li>
          <li>
            <b>3</b>
            <span>See why it jams in about a minute</span>
          </li>
        </ol>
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

        <div className="field">
          <label className="label" htmlFor="place">
            Where is this junction?
          </label>
          <input
            className="input"
            id="place"
            value={s.place}
            placeholder="Road, junction or postal code"
            autoComplete="off"
            enterKeyHint="next"
            onChange={(e) => dispatch({ type: "setPlace", place: e.currentTarget.value })}
          />
          <div className="hint">Planners find your report by this place. Optional.</div>
        </div>

        <TrimSlider
          durationSec={s.durationSec}
          trim={s.trim}
          tooLong={tooLong}
          onChange={(t) => dispatch({ type: "setTrim", ...t })}
        />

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
          <h2 className="h2">Checking the video...</h2>
          <div className="hint">Gemini is looking for the junction and the traffic. This takes up to 20 seconds.</div>
          {slow && <div className="hint">Taking longer than usual.</div>}
        </div>
      </div>
    </Screen>
  );
}

function CheckRow({ ok, label, yes }: { ok: boolean; label: string; yes: string }) {
  return (
    <li>
      <span className="k">{label}</span>
      <span className={ok ? "v" : "v no"}>{ok ? yes : "No"}</span>
    </li>
  );
}

function Headline({ title, lead }: { title: string; lead?: string }) {
  return (
    <div className="field">
      <h2 className="h2">{title}</h2>
      {lead && <p className="lead">{lead}</p>}
    </div>
  );
}

// 5. ready
export function ReadyScreen({ s, onContinue, onStartOver }: { s: Of<"ready">; onContinue: () => void; onStartOver: () => void }) {
  const c = s.check;
  const junction = c?.junctionType.trim() ?? "";
  return (
    <Screen
      title="Clip checked"
      bar={
        <>
          <button type="button" className="main" onClick={onContinue}>
            See why it jams
          </button>
          <button type="button" className="textbtn accent" onClick={onStartOver}>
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
            <Headline title="Looks good" lead={readySummary(junction, c.trafficVisible)} />
            <ul className="card rows">
              <CheckRow ok={junction !== ""} label="Junction" yes={junction} />
              <CheckRow ok={c.trafficVisible} label="Traffic" yes="Clearly visible" />
              <CheckRow ok={c.cameraStable} label="Camera" yes="Steady" />
            </ul>
          </>
        ) : (
          <>
            <Headline title="Looks good" />
            <div className="card wait">You chose to use this clip anyway. Results may be less accurate.</div>
          </>
        )}
      </div>
    </Screen>
  );
}

function readySummary(junction: string, traffic: boolean): string | undefined {
  const parts = [junction ? `A ${junction} junction` : "", traffic ? "traffic clearly visible" : ""].filter(Boolean);
  if (!parts.length) return undefined;
  const text = parts.join(", ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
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
      title="Clip checked"
      bar={
        <>
          <button type="button" className="main" onClick={() => dispatch({ type: "cancel" })}>
            Pick another video
          </button>
          <button type="button" className="textbtn accent" onClick={() => dispatch({ type: "uploadAnyway" })}>
            Upload anyway
          </button>
        </>
      }
    >
      <div className="scroll">
        <div className="status wait" aria-hidden="true">
          !
        </div>
        <Headline title="This clip may not work" lead="A better clip gives a better answer." />
        <ul className="card rows problems">
          {problems.map((p) => {
            const [reason, tip] = splitProblem(p);
            return (
              <li key={p}>
                <b>{reason}</b>
                {tip && <span className="tip">{tip}</span>}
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
      title="Not finished"
      bar={
        s.retryable ? (
          <>
            <button type="button" className="main" onClick={onRetry}>
              Try again
            </button>
            <button type="button" className="textbtn accent" onClick={onStartOver}>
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
        <Headline
          title="Something went wrong on our side."
          lead={
            s.uploaded
              ? "Your video is saved, so you won't need to upload it again."
              : "The upload didn't finish. Check your signal and try again."
          }
        />
      </div>
    </Screen>
  );
}

/** The start screen's picture: a junction with a queue on one approach. */
function Hero() {
  return (
    <div className="hero" aria-hidden="true">
      <svg viewBox="0 0 400 300">
        <rect width="400" height="300" fill="#2b313b" />
        <rect y="120" width="400" height="60" fill="#4a5361" />
        <rect x="170" width="60" height="300" fill="#4a5361" />
        <g fill="#FFB020">
          <rect x="20" y="128" width="26" height="14" rx="3" />
          <rect x="52" y="128" width="26" height="14" rx="3" />
          <rect x="84" y="128" width="26" height="14" rx="3" />
          <rect x="116" y="128" width="26" height="14" rx="3" />
          <rect x="148" y="128" width="16" height="14" rx="3" />
        </g>
        <g fill="#cfd3da">
          <rect x="250" y="158" width="26" height="14" rx="3" />
          <rect x="330" y="158" width="26" height="14" rx="3" />
          <rect x="178" y="20" width="14" height="26" rx="3" />
          <rect x="208" y="230" width="14" height="26" rx="3" />
        </g>
        <circle cx="245" cy="105" r="9" fill="#C8321F" />
        <text x="20" y="40" fill="#fff" fontSize="20" fontWeight="700" fontFamily="system-ui">
          Every day, 6 to 7 pm
        </text>
      </svg>
    </div>
  );
}

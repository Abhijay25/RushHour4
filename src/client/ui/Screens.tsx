import { useEffect, useRef, useState, type ReactNode } from "react";
import { LIMITS } from "../../shared/validation";
import type { VoiceNote } from "../device/voiceRecorder";
import { MAX_RETRIES, type Action, type UploadState } from "../uploadState";
import { clock, megabytes, transferred } from "./trim";
import { PlaceField } from "./PlaceField";
import { TrimSlider } from "./TrimSlider";
import { VoiceRow } from "./VoiceRow";

type Of<S extends UploadState["status"]> = Extract<UploadState, { status: S }>;
type Dispatch = (a: Action) => void;
export type ClipInfo = Partial<Pick<Of<"selected">, "video" | "trim" | "place" | "voice">>;

export const VIDEO_ACCEPT = "video/mp4,video/quicktime,video/webm,video/*";

export function Screen({ title, brand, onCancel, cancelLabel, back, children, bar }: {
  title: string;
  /** Shows the logo and name instead of the centred title bar (Start screen). */
  brand?: boolean;
  onCancel?: () => void;
  cancelLabel?: string;
  /** Shows "Back" instead of "Cancel" on the left. */
  back?: boolean;
  children: ReactNode;
  bar: ReactNode;
}) {
  return (
    <section className="screen">
      {brand ? (
        <header className="brandbar">
          <LogoMark />
          <h1>{title}</h1>
        </header>
      ) : (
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
      )}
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
      brand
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
          <button type="button" className="textbtn accent quiet" aria-disabled={sampleBusy} onClick={() => !sampleBusy && onSample()}>
            Try our sample video
          </button>
        </>
      }
    >
      <div className="scroll start">
        <JunctionHero />
        <div className="field">
          <h2 className="h2">Show us the junction that jams</h2>
          <p className="lead">Film it for 30 seconds or more. We find out why it jams and share it with the planners who can fix it.</p>
        </div>
        <ol className="steps card">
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

        <PlaceField
          value={s.place}
          located={!!s.placePin}
          onType={(place) => dispatch({ type: "setPlace", place })}
          onPick={(p) => dispatch({ type: "pickPlace", ...p })}
        />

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
            <span>{total > 0 ? transferred(done, total) : ""}</span>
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

type Media = { src?: string; poster?: string };

function Chip({ ok, label, yes }: { ok: boolean; label: string; yes: string }) {
  return (
    <li className={ok ? undefined : "no"}>
      <span className="ic" data-i={ok ? "\u2713" : "!"} aria-hidden="true" />
      <span>
        {label}: <b>{ok ? yes : "No"}</b>
      </span>
    </li>
  );
}

/** Status circle and headline on one row, the lead under it. */
function Verdict({ tone, icon, title, lead }: { tone: "go" | "wait" | "stop"; icon: string; title: string; lead?: string }) {
  return (
    <div className="field">
      <div className="verdict">
        <div className={`status ${tone}`} aria-hidden="true">
          {icon}
        </div>
        <h2 className="h2">{title}</h2>
      </div>
      {lead && <p className="lead">{lead}</p>}
    </div>
  );
}

/** The clip being checked: a still frame with the kept range, and the place. */
function ClipCard({ s, media }: { s: ClipInfo & { placePin?: { postal: string } }; media?: Media }) {
  const range = s.trim ? `${clock(s.trim.startSec)} to ${clock(s.trim.endSec)} · ${minutes(s.trim.endSec - s.trim.startSec)}` : "";
  return (
    <div className="card clipcard">
      <div className="frame">
        {media?.poster ? (
          <img src={media.poster} alt="" />
        ) : media?.src ? (
          <video src={`${media.src}#t=${s.trim?.startSec || 0.1}`} muted playsInline preload="auto" aria-hidden="true" />
        ) : (
          <div className="road" />
        )}
        {range && <span className="meta">{range}</span>}
      </div>
      <div className="where">
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" />
        </svg>
        {s.place ? (
          <div>
            <b>{s.place}</b>
            {s.placePin?.postal && <span>Singapore {s.placePin.postal}</span>}
          </div>
        ) : (
          <span className="none">No place added</span>
        )}
      </div>
    </div>
  );
}

function minutes(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} s`;
  const m = Math.round(sec / 6) / 10;
  return `${m % 1 === 0 ? m.toFixed(0) : m.toFixed(1)} min`;
}

function NextCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="nextcard">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

// 5. ready
export function ReadyScreen({ s, media, onContinue, onStartOver }: { s: Of<"ready">; media?: Media; onContinue: () => void; onStartOver: () => void }) {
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
          <button type="button" className="textbtn accent quiet" onClick={onStartOver}>
            Check another video
          </button>
        </>
      }
    >
      <div className="scroll result">
        <ClipCard s={s} media={media} />
        {c ? (
          <>
            <Verdict tone="go" icon={"\u2713"} title="Looks good" lead={readySummary(junction, c.trafficVisible)} />
            <ul className="chips" aria-label="Checks">
              <Chip ok={junction !== ""} label="Junction" yes={junction} />
              <Chip ok={c.trafficVisible} label="Traffic" yes="clearly visible" />
              <Chip ok={c.cameraStable} label="Camera" yes="steady" />
            </ul>
          </>
        ) : (
          <>
            <Verdict tone="go" icon={"\u2713"} title="Looks good" />
            <div className="card wait">You chose to use this clip anyway. Results may be less accurate.</div>
          </>
        )}
        <NextCard title="Next: see why it jams">
          Gemini watches the part you kept and points to the moments that cause the jam. About a minute.
        </NextCard>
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
export function RejectedScreen({ s, media, dispatch }: { s: Of<"rejected">; media?: Media; dispatch: Dispatch }) {
  const problems = s.check?.problems.length ? s.check.problems : [s.reason];
  return (
    <Screen
      title="Clip checked"
      bar={
        <>
          <button type="button" className="main" onClick={() => dispatch({ type: "cancel" })}>
            Pick another video
          </button>
          <button type="button" className="textbtn accent quiet" onClick={() => dispatch({ type: "uploadAnyway" })}>
            Upload anyway
          </button>
        </>
      }
    >
      <div className="scroll result">
        <ClipCard s={s} media={media} />
        <Verdict tone="wait" icon="!" title="This clip may not work" />
        <ul className="card problist">
          {problems.map((p) => {
            const [reason, tip] = splitProblem(p);
            return (
              <li key={p}>
                <span className="ic" aria-hidden="true">
                  !
                </span>
                <div>
                  <b>{reason}</b>
                  {tip && <span className="tip">{tip}</span>}
                </div>
              </li>
            );
          })}
        </ul>
        <NextCard title="What now">
          A better clip gives a better answer. Pick another video, or upload this one anyway and we still look for why it jams.
        </NextCard>
      </div>
    </Screen>
  );
}

// 7. error
export function ErrorScreen({ s, media, onRetry, onStartOver }: { s: Of<"error">; media?: Media; onRetry: () => void; onStartOver: () => void }) {
  return (
    <Screen
      title="Not finished"
      bar={
        s.retryable ? (
          <>
            <button type="button" className="main" onClick={onRetry}>
              Try again
            </button>
            <button type="button" className="textbtn accent quiet" onClick={onStartOver}>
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
      <div className="scroll result">
        {s.uploaded && <ClipCard s={s} media={media} />}
        <Verdict
          tone="stop"
          icon={"\u2715"}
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

/** A traffic signal app icon; the name next to it carries the meaning. */
function LogoMark() {
  return (
    <svg className="logo" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <defs>
        <radialGradient id="logo-glow">
          <stop offset="0" stopColor="var(--accent)" stopOpacity=".7" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect className="logo-body" x=".5" y=".5" width="27" height="27" rx="7.5" fill="#16171A" />
      <circle cx="14" cy="7" r="3" fill="#E5484D" />
      <circle cx="14" cy="14" r="7" fill="url(#logo-glow)" />
      <circle cx="14" cy="14" r="3" fill="var(--accent)" />
      <circle cx="14" cy="21" r="3" fill="#2FB57A" opacity=".35" />
    </svg>
  );
}

const QUEUE = ["#FFB020", "#E8EAEE", "#5B7BA6", "#D9483B", "#FFB020", "#E8EAEE"];

/** A car seen from above, facing right (rotate for other headings). Brake lights at the back. */
function Car({ x, y, color, rot = 0 }: { x: number; y: number; color: string; rot?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot})`}>
      <rect x="-13" y="-7" width="26" height="14" rx="4" fill={color} />
      <rect x="3" y="-5.5" width="6" height="11" rx="2" fill="#1B2027" opacity=".75" />
      <rect x="-9" y="-5" width="4" height="10" rx="1.5" fill="#1B2027" opacity=".45" />
      <circle cx="-12.5" cy="-4.5" r="1.6" fill="#FF3B30" />
      <circle cx="-12.5" cy="4.5" r="1.6" fill="#FF3B30" />
    </g>
  );
}

function Zebra({ x, y, vertical }: { x: number; y: number; vertical?: boolean }) {
  return (
    <g fill="#fff" opacity=".55">
      {[0, 1, 2, 3, 4, 5, 6].map((i) =>
        vertical ? (
          <rect key={i} x={x} y={y + 4 + i * 8} width="12" height="4" rx="1" />
        ) : (
          <rect key={i} x={x + 4 + i * 8} y={y} width="4" height="12" rx="1" />
        ),
      )}
    </g>
  );
}

/** The start screen's picture: a night-time junction with a queue on the west approach. */
function JunctionHero() {
  return (
    <div className="hero" aria-hidden="true">
      <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="hero-ground" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2A303A" />
            <stop offset="1" stopColor="#1E232B" />
          </linearGradient>
          <radialGradient id="hero-red">
            <stop offset="0" stopColor="#FF4D3D" stopOpacity=".55" />
            <stop offset="1" stopColor="#FF4D3D" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="400" height="260" fill="url(#hero-ground)" />
        {/* roads, with a slightly lighter kerb */}
        <g fill="#3B4350" stroke="#4C5564" strokeWidth="2">
          <rect x="-4" y="100" width="408" height="64" rx="0" />
          <rect x="216" y="-4" width="64" height="268" rx="0" />
        </g>
        <rect x="217" y="101" width="62" height="62" fill="#3B4350" />
        {/* centre lines */}
        <g stroke="#fff" strokeOpacity=".5" strokeWidth="2" strokeDasharray="10 8">
          <line x1="0" y1="132" x2="196" y2="132" />
          <line x1="300" y1="132" x2="400" y2="132" />
          <line x1="248" y1="0" x2="248" y2="80" />
          <line x1="248" y1="184" x2="248" y2="260" />
        </g>
        {/* stop lines and zebras on all four arms */}
        <g fill="#fff" opacity=".8">
          <rect x="194" y="133" width="3" height="30" />
          <rect x="299" y="101" width="3" height="31" />
          <rect x="217" y="78" width="31" height="3" />
          <rect x="249" y="183" width="30" height="3" />
        </g>
        <Zebra x={200} y={101} vertical />
        <Zebra x={284} y={101} vertical />
        <Zebra x={216} y={84} />
        <Zebra x={216} y={168} />
        {/* the queue: the story */}
        {QUEUE.map((c, i) => (
          <Car key={i} x={176 - i * 32} y={148} color={c} />
        ))}
        {/* east-bound lane flows away */}
        <Car x={350} y={116} color="#E8EAEE" rot={180} />
        {/* north-south traffic crossing on green */}
        <g className="hero-ns">
          <Car x={264} y={30} color="#E8EAEE" rot={90} />
          <Car x={264} y={-100} color="#5B7BA6" rot={90} />
        </g>
        <g className="hero-ns slow">
          <Car x={232} y={240} color="#FFB020" rot={-90} />
        </g>
        {/* signal head at the north-east corner, red lit */}
        <circle cx="300" cy="72" r="26" fill="url(#hero-red)" />
        <rect x="292" y="52" width="16" height="40" rx="5" fill="#111418" stroke="#4C5564" />
        <circle cx="300" cy="62" r="4.5" fill="#FF4D3D" />
        <circle cx="300" cy="72" r="4.5" fill="#5A4A1E" />
        <circle cx="300" cy="82" r="4.5" fill="#1E4434" />
      </svg>
      <span className="hero-badge">
        <i />
        Every day, 6 to 7 pm
      </span>
    </div>
  );
}

import { useEffect, useReducer, useRef, useState } from "react";
import type { Diagnosis, TurnCount } from "../../shared/types";
import { ClipRow, Screen, type ClipInfo } from "./Screens";
import { clock, spokenTime } from "./trim";

type State =
  | { status: "loading"; attempt: number }
  | { status: "done"; diagnosis: Diagnosis }
  | { status: "error"; retryable: boolean; attempt: number };

type Event = { type: "loaded"; diagnosis: Diagnosis } | { type: "failed"; retryable: boolean } | { type: "retry" };

function reduce(s: State, e: Event): State {
  switch (e.type) {
    case "loaded":
      return s.status === "loading" ? { status: "done", diagnosis: e.diagnosis } : s;
    case "failed":
      return s.status === "loading" ? { status: "error", retryable: e.retryable, attempt: s.attempt } : s;
    case "retry":
      return s.status === "error" && s.retryable ? { status: "loading", attempt: s.attempt + 1 } : s;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isText = (v: unknown) => typeof v === "string";

/** Checks every field the screen renders, so a bad answer shows the error screen instead of crashing. */
export function isDiagnosis(v: unknown): v is Diagnosis {
  if (!isObj(v) || !isText(v.summary) || !Array.isArray(v.causes) || !Array.isArray(v.turnCounts)) return false;
  const causesOk = v.causes.every(
    (c) =>
      isObj(c) && isText(c.title) && isText(c.explanation) && Array.isArray(c.evidence) &&
      c.evidence.every((e) => isObj(e) && isNum(e.atSec) && isText(e.what)),
  );
  const countsOk = v.turnCounts.every(
    (r) => isObj(r) && isText(r.approach) && isNum(r.left) && isNum(r.straight) && isNum(r.right) && isNum(r.perMinutes),
  );
  const s = v.signal;
  const signalOk =
    s === null ||
    (isObj(s) &&
      (s.cycleSec === undefined || isNum(s.cycleSec)) &&
      (s.greenSec === undefined || (isObj(s.greenSec) && Object.values(s.greenSec).every(isNum))));
  return causesOk && countsOk && signalOk && ["low", "medium", "high"].includes(v.confidence as string);
}

class NotRetryable extends Error {}

async function fetchDiagnosis(uploadId: string, signal: AbortSignal): Promise<Diagnosis> {
  const res = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/diagnose`, { method: "POST", signal });
  // 404 and 409 mean this upload can't be diagnosed; asking again won't help.
  if (res.status === 404 || res.status === 409) throw new NotRetryable();
  if (!res.ok) throw new Error(`diagnose failed: ${res.status}`);
  const data: unknown = await res.json();
  if (!isDiagnosis(data)) throw new Error("malformed diagnosis");
  return data;
}

const CONFIDENCE = { low: "Low confidence", medium: "Medium confidence", high: "High confidence" };

const minutes = (n: number) => String(Math.round(n * 10) / 10);

export function DiagnosisScreen({ uploadId, videoSrc, poster, startSec, clip, onBack, onStartOver }: {
  uploadId: string;
  videoSrc?: string;
  poster?: string;
  startSec: number;
  clip: ClipInfo;
  onBack: () => void;
  onStartOver: () => void;
}) {
  const [state, dispatch] = useReducer(reduce, { status: "loading", attempt: 0 });
  const attempt = state.status === "done" ? -1 : state.attempt;

  useEffect(() => {
    if (attempt < 0) return;
    const controller = new AbortController();
    fetchDiagnosis(uploadId, controller.signal).then(
      (diagnosis) => {
        if (!controller.signal.aborted) dispatch({ type: "loaded", diagnosis });
      },
      (err) => {
        if (!controller.signal.aborted) dispatch({ type: "failed", retryable: !(err instanceof NotRetryable) });
      },
    );
    return () => controller.abort();
  }, [uploadId, attempt]);

  if (state.status === "loading") return <Loading clip={clip} poster={poster} onBack={onBack} onStartOver={onStartOver} />;

  if (state.status === "error") {
    return (
      <Screen
        title="Why it jams"
        onCancel={onBack}
        back
        bar={
          state.retryable ? (
            <>
              <button type="button" className="main" onClick={() => dispatch({ type: "retry" })}>
                Try again
              </button>
              <button type="button" className="textbtn" onClick={onStartOver}>
                Check another video
              </button>
            </>
          ) : (
            <button type="button" className="main" onClick={onStartOver}>
              Check another video
            </button>
          )
        }
      >
        <div className="scroll">
          <div className="status stop" aria-hidden="true">
            &#10005;
          </div>
          <div className="field">
            <h2 className="h2">Something went wrong on our side.</h2>
            <p className="lead">We couldn't finish the diagnosis. Your clip is still uploaded.</p>
          </div>
        </div>
      </Screen>
    );
  }

  return <Result d={state.diagnosis} videoSrc={videoSrc} poster={poster} startSec={startSec} onBack={onBack} onStartOver={onStartOver} />;
}

function Loading({ clip, poster, onBack, onStartOver }: {
  clip: ClipInfo;
  poster?: string;
  onBack: () => void;
  onStartOver: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 60_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <Screen
      title="Why it jams"
      onCancel={onBack}
      back
      bar={
        <button type="button" className="second" onClick={onStartOver}>
          Check another video
        </button>
      }
    >
      <div className="up">
        <ClipRow s={clip} poster={poster} />
        <div className="scan" aria-hidden="true" />
        <div aria-live="polite">
          <h2 className="h2">Gemini is watching the clip...</h2>
          <div className="hint">This can take up to a minute.</div>
          {slow && <div className="hint">Taking longer than usual.</div>}
        </div>
      </div>
    </Screen>
  );
}

function Result({ d, videoSrc, poster, startSec, onBack, onStartOver }: {
  d: Diagnosis;
  videoSrc?: string;
  poster?: string;
  startSec: number;
  onBack: () => void;
  onStartOver: () => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);

  const playFrom = (sec: number, key: string) => {
    const v = player.current;
    if (!v) return;
    v.currentTime = sec;
    const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    v.scrollIntoView?.({ behavior: smooth ? "smooth" : "auto", block: "nearest" });
    setPlayingKey(key);
    void v.play()?.catch(() => setPlayingKey(null));
  };

  const green = Object.entries(d.signal?.greenSec ?? {});
  const hasSignal = d.signal?.cycleSec !== undefined || green.length > 0;

  return (
    <Screen
      title="Why it jams"
      onCancel={onBack}
      back
      bar={
        <button type="button" className="second" onClick={onStartOver}>
          Check another video
        </button>
      }
    >
      <div className="scroll diag">
        {videoSrc && (
          <div className="stickyvid">
            <div className="preview">
              <video
                ref={player}
                src={videoSrc}
                poster={poster}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => {
                  if (e.currentTarget.currentTime === 0) e.currentTarget.currentTime = startSec;
                }}
                onPause={() => setPlayingKey(null)}
              />
            </div>
          </div>
        )}

        <div className="answer">
          <div className="eyebrow">
            <span>In short</span>
            <span className={`pill ${d.confidence}`}>{CONFIDENCE[d.confidence]}</span>
          </div>
          <p>{d.summary}</p>
        </div>
        {d.confidence === "low" && (
          <div className="card wait">Gemini isn't sure about this one. Watch the clips before acting on it.</div>
        )}

        {d.causes.length === 0 ? (
          <div className="card">No clear cause found in this clip.</div>
        ) : (
          <>
            <p className="sect">{d.causes.length === 1 ? "1 cause" : `${d.causes.length} causes`}</p>
            {d.causes.map((c, i) => (
              <article key={i} className="card cause">
                <div className="n">
                  <b aria-hidden="true">{i + 1}</b>
                  <h3>{c.title}</h3>
                </div>
                <p className="hint">{c.explanation}</p>
                {c.evidence.length > 0 && (
                  <ul className="moments">
                    {c.evidence.map((e, j) => {
                      const key = `${i}-${j}`;
                      const inner = (
                        <>
                          <span className="ts" aria-hidden="true">
                            {videoSrc && "▶ "}
                            {clock(e.atSec)}
                          </span>
                          <span>{e.what}</span>
                        </>
                      );
                      return (
                        <li key={key}>
                          {videoSrc ? (
                            <button
                              type="button"
                              className={playingKey === key ? "moment on" : "moment"}
                              aria-label={`Play from ${spokenTime(e.atSec)}: ${e.what}`}
                              onClick={() => playFrom(e.atSec, key)}
                            >
                              {inner}
                            </button>
                          ) : (
                            <div className="moment">{inner}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </article>
            ))}
          </>
        )}

        {d.turnCounts.length > 0 && <Counts rows={d.turnCounts} />}

        {d.signal && hasSignal && (
          <>
            <p className="sect">Traffic lights</p>
            <div className="lights">
              {d.signal.cycleSec !== undefined && (
                <div>
                  <b>{minutes(d.signal.cycleSec)} s</b>
                  <span>Full cycle</span>
                </div>
              )}
              {green.map(([approach, sec]) => (
                <div key={approach}>
                  <b>{minutes(sec)} s</b>
                  <span>Green, {approach.charAt(0).toLowerCase() + approach.slice(1)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Screen>
  );
}

/** 0.5 -> "Vehicles in 30 seconds", 3 -> "Vehicles in 3 minutes" */
function perLabel(perMinutes: number): string {
  if (perMinutes < 2) return `Vehicles in ${Math.round(perMinutes * 60)} seconds`;
  return `Vehicles in ${minutes(perMinutes)} minutes`;
}

const TURNS = [
  { key: "left", label: "Left", cls: "L" },
  { key: "straight", label: "Straight", cls: "S" },
  { key: "right", label: "Right", cls: "R" },
] as const;

function Counts({ rows }: { rows: TurnCount[] }) {
  const same = rows.every((r) => r.perMinutes === rows[0].perMinutes);
  return (
    <>
      <p className="sect">{same ? perLabel(rows[0].perMinutes) : "Vehicles counted"}</p>
      <div className="card flows">
        {rows.map((r, i) => {
          const total = r.left + r.straight + r.right;
          return (
            <div key={i} className="flow" role="group" aria-label={r.approach}>
              <div className="row1">
                <b>{r.approach}</b>
                <span>{same ? total : `${total} in ${minutes(r.perMinutes)} min`}</span>
              </div>
              <div className="bars" aria-hidden="true">
                {TURNS.filter((t) => r[t.key] > 0).map((t) => (
                  <span key={t.key} className={t.cls} style={{ flex: r[t.key] }}>
                    {r[t.key]}
                  </span>
                ))}
              </div>
              <p className="sr">{`Left ${r.left}, straight ${r.straight}, right ${r.right}`}</p>
            </div>
          );
        })}
        <div className="legend" aria-hidden="true">
          {TURNS.map((t) => (
            <span key={t.key}>
              <i className={t.cls} />
              {t.label}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

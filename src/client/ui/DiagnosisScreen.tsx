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
          <p className="big">Something went wrong on our side.</p>
          <p className="hint">We couldn't finish the diagnosis. Your clip is still uploaded.</p>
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
          <p className="big">Gemini is watching the clip...</p>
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
      bar={
        <button type="button" className="second" onClick={onStartOver}>
          Check another video
        </button>
      }
    >
      <div className="scroll">
        {videoSrc && (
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
        )}

        <div className="field">
          <p>{d.summary}</p>
          <span className={`pill ${d.confidence}`}>{CONFIDENCE[d.confidence]}</span>
          {d.confidence === "low" && (
            <div className="card wait">Gemini isn't sure about this one. Watch the clips before acting on it.</div>
          )}
        </div>

        {d.causes.length === 0 ? (
          <div className="card">No clear cause found in this clip.</div>
        ) : (
          d.causes.map((c, i) => (
            <article key={i} className="card cause">
              <h2>{c.title}</h2>
              <p>{c.explanation}</p>
              {c.evidence.length > 0 && (
                <ul className="evidence">
                  {c.evidence.map((e, j) => {
                    const key = `${i}-${j}`;
                    return (
                      <li key={key}>
                        {videoSrc ? (
                          <button
                            type="button"
                            className={playingKey === key ? "chip on" : "chip"}
                            aria-label={`Play from ${spokenTime(e.atSec)}`}
                            onClick={() => playFrom(e.atSec, key)}
                          >
                            <span aria-hidden="true">&#9654; {clock(e.atSec)}</span>
                          </button>
                        ) : (
                          <span className="chip">{clock(e.atSec)}</span>
                        )}
                        <span>{e.what}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </article>
          ))
        )}

        {d.turnCounts.length > 0 && <Counts rows={d.turnCounts} />}

        {d.signal && hasSignal && (
          <div className="field">
            <div className="label">Traffic lights</div>
            {d.signal.cycleSec !== undefined && <div className="num">Cycle {minutes(d.signal.cycleSec)} s</div>}
            {green.map(([approach, sec]) => (
              <div key={approach} className="num">
                Green {minutes(sec)} s: {approach}
              </div>
            ))}
          </div>
        )}
      </div>
    </Screen>
  );
}

function Counts({ rows }: { rows: TurnCount[] }) {
  const same = rows.every((r) => r.perMinutes === rows[0].perMinutes);
  return (
    <div className="field">
      <div className="label">{same ? `Vehicles per ${minutes(rows[0].perMinutes)} minutes` : "Vehicles counted"}</div>
      <div className="tablebox">
        <table className="counts">
          <thead>
            <tr>
              <th scope="col">Approach</th>
              <th scope="col">Left</th>
              <th scope="col">Straight</th>
              <th scope="col">Right</th>
              {!same && <th scope="col">Minutes</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th scope="row">{r.approach}</th>
                <td>{r.left}</td>
                <td>{r.straight}</td>
                <td>{r.right}</td>
                {!same && <td>{minutes(r.perMinutes)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

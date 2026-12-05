import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { LIMITS } from "../../shared/validation";
import { clock, keptLength, moveHandle, pickHandle, spokenTime, type Handle, type Trim } from "./trim";

type Props = {
  durationSec: number;
  trim: Trim;
  tooLong: boolean;
  onChange: (trim: Trim) => void;
};

const KEY_STEP: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };

export function TrimSlider({ durationSec, trim, tooLong, onChange }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef<Handle | null>(null);
  const pct = (sec: number) => `${(sec / durationSec) * 100}%`;

  const onKeyDown = (handle: Handle) => (e: KeyboardEvent) => {
    const step = KEY_STEP[e.key];
    if (!step) return;
    e.preventDefault();
    const from = handle === "start" ? trim.startSec : trim.endSec;
    onChange(moveHandle(trim, handle, from + step * (e.shiftKey ? 10 : 1), durationSec));
  };

  const secAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return 0;
    return ((clientX - box.left) / box.width) * durationSec;
  };

  // The track picks the handle from where the press is, not from which button got it:
  // at the minimum gap the two 48px hit areas overlap and End's would win.
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const which = pickHandle(secAt(e.clientX), trim);
    dragging.current = which;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.querySelector<HTMLElement>(`[aria-label="${which === "start" ? "Start" : "End"}"]`)?.focus();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (dragging.current) onChange(moveHandle(trim, dragging.current, secAt(e.clientX), durationSec));
  };
  const onPointerUp = () => {
    dragging.current = null;
  };

  const handle = (which: Handle, label: string, sec: number, min: number, max: number) => (
    <button
      type="button"
      className="handle"
      style={{ left: pct(sec) }}
      role="slider"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={sec}
      aria-valuetext={spokenTime(sec)}
      onKeyDown={onKeyDown(which)}
    />
  );

  const { startSec, endSec } = trim;
  return (
    <div className="field">
      <div className="trimhead">
        <span className="label" id="trim-l">
          Keep the part with the jam
        </span>
        <span className="v">
          {clock(startSec)} to {clock(endSec)} · {keptLength(endSec - startSec)}
        </span>
      </div>
      <div className="trimwrap">
        <div
          className="trim"
          role="group"
          aria-labelledby="trim-l"
          ref={track}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div className="out l" style={{ left: 0, width: pct(startSec) }} />
          <div className="out r" style={{ right: 0, width: `calc(100% - ${pct(endSec)})` } as CSSProperties} />
          <div className={tooLong ? "keep bad" : "keep"} style={{ left: pct(startSec), width: pct(endSec - startSec) }} />
          {handle("start", "Start", startSec, 0, endSec - LIMITS.minSec)}
          {handle("end", "End", endSec, startSec + LIMITS.minSec, durationSec)}
        </div>
      </div>
      <div className="ticks">
        <span>0:00</span>
        <span>{clock(durationSec)}</span>
      </div>
      <div className={tooLong ? "hint err" : "hint"}>
        {tooLong ? "Keep up to 10 minutes. Drag the slider to the worst part." : "Keep 30 seconds to 10 minutes."}
      </div>
    </div>
  );
}

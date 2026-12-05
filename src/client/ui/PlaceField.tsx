import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { canLocate, locate, LOCATE_MESSAGES, searchPlaces, SEARCH_DEBOUNCE_MS, shouldSearch, type Place } from "../places";

const LIST_ID = "place-suggestions";
const MY_LOCATION = "My location";

/** The place input with address suggestions under it and a "Use my location" button. */
export function PlaceField({ value, located, onType, onPick }: {
  value: string;
  /** The place has coordinates (picked or located). */
  located: boolean;
  onType: (text: string) => void;
  onPick: (p: Place) => void;
}) {
  const [suggestions, setSuggestions] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [finding, setFinding] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const request = useRef<AbortController>(undefined);
  const latest = useRef(0);
  const locating = useRef(0);
  const mounted = useRef(true);

  const cancelSearch = () => {
    clearTimeout(timer.current);
    request.current?.abort();
    latest.current++;
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelSearch();
    };
  }, []);

  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  /** Closes the list and drops any search still waiting, so a late answer can't reopen it. */
  const dismiss = () => {
    cancelSearch();
    close();
  };

  /** A location still being found must not overwrite what the commuter types or picks meanwhile. */
  const stopLocating = () => {
    locating.current++;
    setFinding(false);
  };

  const type = (text: string) => {
    onType(text);
    setLocateError(null);
    stopLocating();
    // Options for the old text must not stay pickable while the new search waits.
    dismiss();
    setSuggestions([]);
    if (!shouldSearch(text)) return;
    const n = latest.current;
    timer.current = setTimeout(async () => {
      const controller = new AbortController();
      request.current = controller;
      try {
        const found = await searchPlaces(text, controller.signal);
        // A slower answer to an older query must not replace a newer one.
        if (n !== latest.current) return;
        setSuggestions(found);
        setActive(-1);
        setOpen(found.length > 0);
      } catch {
        // Aborted by a newer query or unmount.
      }
    }, SEARCH_DEBOUNCE_MS);
  };

  const pick = (p: Place) => {
    stopLocating();
    dismiss();
    setLocateError(null);
    onPick(p);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") cancelSearch();
    if (!open) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      pick(suggestions[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
    }
  };

  const useMyLocation = async () => {
    dismiss();
    setLocateError(null);
    setFinding(true);
    const run = ++locating.current;
    const r = await locate();
    if (!mounted.current || run !== locating.current) return;
    setFinding(false);
    if (r.ok) onPick({ label: MY_LOCATION, postal: "", lat: r.lat, lng: r.lng });
    else setLocateError(LOCATE_MESSAGES[r.reason]);
  };

  const status = located ? "Location added" : locateError;

  return (
    <div className="field place-field">
      <label className="label" htmlFor="place">
        Where is this junction?
      </label>
      <div className="search">
        <svg className="ico" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M10 2a8 8 0 0 1 6.3 12.9l5.4 5.4-1.4 1.4-5.4-5.4A8 8 0 1 1 10 2m0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12" />
        </svg>
        <input
          className="input"
          id="place"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={LIST_ID}
          aria-activedescendant={open && active >= 0 ? `place-suggestion-${active}` : undefined}
          value={value}
          placeholder="Road, junction or postal code"
          autoComplete="off"
          enterKeyHint="search"
          onChange={(e) => type(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          onBlur={dismiss}
        />
      </div>
      <ul className="results" id={LIST_ID} role="listbox" aria-label="Suggested places" hidden={!open}>
        {open &&
          suggestions.map((p, i) => (
            <li
              key={p.label}
              id={`place-suggestion-${i}`}
              className="place-suggestion"
              role="option"
              aria-selected={i === active}
              // pointerdown, so the input's blur doesn't close the list before the pick lands.
              onPointerDown={(e) => {
                e.preventDefault();
                pick(p);
              }}
            >
              <span className="pin" aria-hidden="true" />
              <span>
                <span className="t">{p.label}</span>
                {p.postal && <span className="a">Singapore {p.postal}</span>}
              </span>
            </li>
          ))}
      </ul>
      {canLocate() && (
        <button type="button" className="locbtn" disabled={finding} onClick={useMyLocation}>
          {finding ? (
            <span className="spin" aria-hidden="true" />
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8m-1-7h2v3.1A8 8 0 0 1 19.9 11H23v2h-3.1A8 8 0 0 1 13 19.9V23h-2v-3.1A8 8 0 0 1 4.1 13H1v-2h3.1A8 8 0 0 1 11 4.1zm1 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12" />
            </svg>
          )}
          {finding ? "Finding where you are..." : "Use my location"}
        </button>
      )}
      <p className={located ? "hint place-status ok" : "hint place-status"} aria-live="polite">
        {status ?? "Planners find your report by this place. Optional."}
      </p>
    </div>
  );
}

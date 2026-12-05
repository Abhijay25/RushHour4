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

  const type = (text: string) => {
    onType(text);
    setLocateError(null);
    cancelSearch();
    if (!shouldSearch(text)) {
      setSuggestions([]);
      close();
      return;
    }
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
    cancelSearch();
    close();
    setLocateError(null);
    onPick(p);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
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
      close();
    }
  };

  const useMyLocation = async () => {
    cancelSearch();
    close();
    setLocateError(null);
    setFinding(true);
    const r = await locate();
    if (!mounted.current) return;
    setFinding(false);
    if (r.ok) onPick({ label: MY_LOCATION, postal: "", lat: r.lat, lng: r.lng });
    else setLocateError(LOCATE_MESSAGES[r.reason]);
  };

  const status = located ? "Location added" : locateError;

  return (
    <div className="field place-field">
      <label className="label" htmlFor="place">
        Place <small>optional</small>
      </label>
      <input
        className="input"
        id="place"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={LIST_ID}
        aria-activedescendant={open && active >= 0 ? `place-suggestion-${active}` : undefined}
        value={value}
        placeholder="Road names or a landmark"
        autoComplete="off"
        enterKeyHint="next"
        onChange={(e) => type(e.currentTarget.value)}
        onKeyDown={onKeyDown}
        onBlur={close}
      />
      <ul className="place-suggestions" id={LIST_ID} role="listbox" aria-label="Suggested places" hidden={!open}>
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
              {p.label}
            </li>
          ))}
      </ul>
      {canLocate() && (
        <button type="button" className="place-locate" disabled={finding} onClick={useMyLocation}>
          {finding ? "Finding you..." : "Use my location"}
        </button>
      )}
      <p className="place-status" aria-live="polite">
        {status}
      </p>
    </div>
  );
}

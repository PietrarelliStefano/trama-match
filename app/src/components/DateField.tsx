import { ChevronLeft, ChevronRight } from "lucide-react";
import { Icon } from "./Icon";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  MAX_YEAR, MIN_YEAR, MONTHS, WEEKDAYS,
  formatItalianDate, isoParts, longItalianDate, maskDigits, monthGrid, parseItalianDate, shiftDays, shiftMonths, toIso, todayIso,
} from "../lib/dates";
import { Dialog } from "./Dialog";
import "./DateField.css";

interface Props {
  /** ISO date ("yyyy-mm-dd"), or "" for none. */
  value: string;
  /** A valid date (or "" for an emptied field); never called with text that is not a date. */
  onChange: (iso: string) => void;
  /** The analyst is done with the field (left it, pressed Enter, picked a day): the moment to save. */
  onCommit?: (iso: string) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}

/**
 * Date written the Italian way, day/month/year, whatever the language of the
 * system (the native date input follows the system and shows mm/dd/yyyy).
 * Typed freely (5/11/26, 05-11-2026, 5.11.2026, «oggi», «ieri»), with ↑ ↓ to
 * move by a day and a calendar to pick from.
 */
export function DateField({ value, onChange, onCommit, label, id, disabled }: Props) {
  const ownId = useId();
  const inputId = id ?? `date-${ownId}`;
  const [text, setText] = useState(() => formatItalianDate(value));
  const [touched, setTouched] = useState(false);
  const [picking, setPicking] = useState(false);
  // The value this field last sent out: a different one coming in is a change made elsewhere.
  const sent = useRef(value);

  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(formatItalianDate(value));
    setTouched(false);
  }, [value]);

  const invalid = touched && parseItalianDate(text, { yearOptional: true }) === null;

  const emit = (iso: string) => {
    if (iso === sent.current) return;
    sent.current = iso;
    onChange(iso);
  };

  /** Sets a date chosen without typing (arrows, calendar) and shows it in full. */
  const choose = (iso: string) => {
    setText(formatItalianDate(iso));
    setTouched(false);
    emit(iso);
  };

  const type = (raw: string) => {
    // Digits get their slashes as in the suite's field (23112026 → 23/11/2026); words and dots stay as typed.
    const next = maskDigits(raw, raw.length > text.length);
    setText(next);
    // While typing the year must be there: "5/1" is on its way to "5/11/2026".
    const iso = parseItalianDate(next);
    if (iso !== null) emit(iso);
  };

  /** Reads the field as it stands; a valid date is rewritten in full, an invalid one stays to be corrected. */
  const settle = (): string | null => {
    const iso = parseItalianDate(text, { yearOptional: true });
    setTouched(true);
    if (iso === null) return null;
    setText(formatItalianDate(iso));
    emit(iso);
    return iso;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 7 : 1);
      const current = parseItalianDate(text, { yearOptional: true });
      // An empty or unreadable field starts from today.
      const next = current ? shiftDays(current, step) : todayIso();
      if (next) choose(next);
    } else if (e.key === "Enter") {
      const iso = settle();
      if (iso !== null) onCommit?.(iso);
    }
  };

  return (
    <div className={`field date-field${invalid ? " invalid" : ""}`}>
      <label htmlFor={inputId}>{label}</label>
      <div className="date-field-row">
        <input
          id={inputId}
          className="input tabular"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          placeholder="gg/mm/aaaa"
          value={text}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${inputId}-error` : undefined}
          title="Giorno/mese/anno, anche «oggi» o «ieri». ↑ ↓ cambiano il giorno"
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            const iso = settle();
            if (iso !== null) onCommit?.(iso);
          }}
        />
        <button
          type="button"
          className="btn icon date-field-open"
          disabled={disabled}
          onClick={() => setPicking(true)}
          aria-label={`Scegli dal calendario: ${label}`}
          title="Scegli dal calendario"
        >
          <CalendarIcon />
        </button>
      </div>
      {invalid && (
        <span id={`${inputId}-error`} className="date-field-error" role="alert">
          Data non valida
        </span>
      )}
      {picking && (
        <CalendarDialog
          title={label}
          value={parseItalianDate(text, { yearOptional: true }) || sent.current}
          onClose={() => setPicking(false)}
          onPick={(iso) => {
            setPicking(false);
            choose(iso);
            onCommit?.(iso);
          }}
        />
      )}
    </div>
  );
}

function CalendarIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="1.7" y="3" width="12.6" height="11.3" rx="1.6" />
      <path d="M1.7 6.6h12.6M5 1.4v3M11 1.4v3" strokeLinecap="round" />
    </svg>
  );
}

interface CalendarProps {
  title: string;
  value: string;
  onPick: (iso: string) => void;
  onClose: () => void;
}

/** One month at a time, Monday first. Arrows move the day, PagSu/PagGiù the month, Enter picks. */
function CalendarDialog({ title, value, onPick, onClose }: CalendarProps) {
  const today = todayIso();
  const [cursor, setCursor] = useState(() => (isoParts(value) ? value : today));
  const grid = useRef<HTMLDivElement>(null);
  // Focus follows the cursor at the start and after a key press: clicking the month arrows must not steal it.
  const follow = useRef(true);
  const { year, month } = isoParts(cursor)!;

  useEffect(() => {
    if (!follow.current) return;
    grid.current?.querySelector<HTMLElement>(`[data-day="${cursor}"]`)?.focus();
  }, [cursor]);

  const move = (next: string, focus = true) => {
    if (!next) return;
    follow.current = focus;
    setCursor(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, () => string> = {
      ArrowLeft: () => shiftDays(cursor, -1),
      ArrowRight: () => shiftDays(cursor, 1),
      ArrowUp: () => shiftDays(cursor, -7),
      ArrowDown: () => shiftDays(cursor, 7),
      PageUp: () => shiftMonths(cursor, -1),
      PageDown: () => shiftMonths(cursor, 1),
      Home: () => toIso(year, month, 1),
      End: () => shiftDays(shiftMonths(toIso(year, month, 1), 1), -1) || cursor,
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    move(step());
  };

  const canGoBack = year > MIN_YEAR || month > 1;
  const canGoOn = year < MAX_YEAR || month < 12;

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost bordered date-cal-clear" onClick={() => onPick("")}>
            Nessuna data
          </button>
          <button type="button" className="btn" onClick={() => onPick(today)}>
            Oggi
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Annulla
          </button>
        </>
      }
    >
      <div className="date-cal">
        <div className="date-cal-head">
          <button type="button" className="btn icon" disabled={!canGoBack} onClick={() => move(shiftMonths(cursor, -1), false)} aria-label="Mese precedente" title="Mese precedente (PagSu)">
            <Icon icon={ChevronLeft} />
          </button>
          <strong className="date-cal-month" aria-live="polite">
            {MONTHS[month - 1]} {year}
          </strong>
          <button type="button" className="btn icon" disabled={!canGoOn} onClick={() => move(shiftMonths(cursor, 1), false)} aria-label="Mese successivo" title="Mese successivo (PagGiù)">
            <Icon icon={ChevronRight} />
          </button>
        </div>
        <div className="date-cal-grid" role="grid" aria-label={`${MONTHS[month - 1]} ${year}`} ref={grid} onKeyDown={onKeyDown}>
          <div className="date-cal-row" role="row">
            {WEEKDAYS.map((d) => (
              <span key={d} className="date-cal-weekday" role="columnheader">
                {d}
              </span>
            ))}
          </div>
          {monthGrid(year, month).map((week, i) => (
            <div key={i} className="date-cal-row" role="row">
              {week.map((iso, j) =>
                iso ? (
                  <button
                    key={iso}
                    type="button"
                    role="gridcell"
                    data-day={iso}
                    className={`date-cal-day tabular${iso === value ? " selected" : ""}${iso === today ? " today" : ""}`}
                    tabIndex={iso === cursor ? 0 : -1}
                    autoFocus={iso === cursor}
                    aria-selected={iso === value}
                    aria-current={iso === today ? "date" : undefined}
                    aria-label={longItalianDate(iso) + (iso === today ? ", oggi" : "")}
                    onClick={() => onPick(iso)}
                  >
                    {Number(iso.slice(8))}
                  </button>
                ) : (
                  <span key={`empty-${j}`} role="gridcell" aria-hidden />
                ),
              )}
            </div>
          ))}
        </div>
        <p className="muted hint date-cal-help">Frecce: giorno · PagSu/PagGiù: mese · Invio: scegli</p>
      </div>
    </Dialog>
  );
}

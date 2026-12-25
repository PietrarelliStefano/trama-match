import { X } from "lucide-react";
import { Icon } from "./Icon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isOpenSelect } from "../lib/keys";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open dialogs, innermost last: only that one reacts to Esc and Tab. */
const stack: HTMLElement[] = [];

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

export function Dialog({ title, onClose, children, footer, wide }: DialogProps) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Read while rendering: by the time effects run, an autoFocus child already holds the focus.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));

  // Initial focus (an autoFocus element wins, then the first field or button of the body), focus kept inside,
  // and focus back to the opener when the dialog goes away.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    stack.push(el);
    if (!el.contains(document.activeElement)) {
      const body = el.querySelector<HTMLElement>(".dialog-body");
      const first =
        (body && focusables(body)[0]) ?? focusables(el).find((f) => !f.classList.contains("dialog-close")) ?? el;
      first.focus();
    }
    return () => {
      const i = stack.indexOf(el);
      if (i >= 0) stack.splice(i, 1);
      if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
    };
  }, [opener]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = box.current;
      if (!el || stack[stack.length - 1] !== el) return;
      // An open Select (A6) closes its own list first.
      if (e.key === "Escape" && isOpenSelect(e.target)) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key === "Tab") {
        const items = focusables(el);
        if (items.length === 0) {
          e.preventDefault();
          el.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement as HTMLElement | null;
        const inside = active ? el.contains(active) : false;
        if (e.shiftKey && (!inside || active === first || active === el)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (!inside || active === last)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        className={`dialog${wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="dialog-head">
          <h2>{title}</h2>
          <button className="btn ghost sm icon dialog-close" onClick={onClose} aria-label="Chiudi" title="Chiudi (Esc)">
            <Icon icon={X} />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  );
}

interface ConfirmProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  /** "danger" (default) for what removes something, "primary" for a plain confirmation. */
  confirmTone?: "danger" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ title, message, confirmLabel, confirmTone = "danger", onConfirm, onCancel }: ConfirmProps) {
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            Annulla
          </button>
          <button className={confirmTone === "danger" ? "btn danger solid" : "btn primary"} onClick={onConfirm} autoFocus>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div>{message}</div>
    </Dialog>
  );
}

interface CloseGuard {
  /** Use it for Esc, ✕ and «Annulla»: closes at once when nothing changed, asks otherwise. */
  requestClose: () => void;
  /** Render it beside the dialog: the question, while it is being asked. */
  prompt: ReactNode;
}

/**
 * A window with changes to save must not lose them to Esc or ✕: «Hai modifiche non salvate»
 * with Salva / Scarta / Continua a modificare. `save` saves and closes by itself (as the window's own «Salva»).
 */
export function useCloseGuard(dirty: boolean, close: () => void, save: () => void | Promise<void>, canSave = true): CloseGuard {
  const [asking, setAsking] = useState(false);
  const requestClose = () => {
    if (dirty) setAsking(true);
    else close();
  };
  const prompt = asking ? (
    <Dialog
      title="Hai modifiche non salvate"
      onClose={() => setAsking(false)}
      footer={
        <>
          <button className="btn" onClick={() => setAsking(false)}>
            Continua a modificare
          </button>
          <button className="btn danger" onClick={() => { setAsking(false); close(); }}>
            Scarta
          </button>
          <button className="btn primary" disabled={!canSave} onClick={() => { setAsking(false); void save(); }} autoFocus>
            Salva
          </button>
        </>
      }
    >
      <div>
        Chiudendo adesso le modifiche fatte in questa finestra vanno perse.
        {!canSave && <> Così come sono non si possono salvare: correggi i valori segnalati, oppure scartale.</>}
      </div>
    </Dialog>
  ) : null;
  return { requestClose, prompt };
}

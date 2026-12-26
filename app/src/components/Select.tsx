/**
 * The choice from a list of Trama Match (A6, PROGETTAZIONE.md §14.A6), in place of the native `<select>`: the same
 * look in the Mac window and in the browser, groups as headings, the whole keyboard and the search by letters
 * (logic in `selectModel.ts`). Options come as `options` or as `<option>` / `<optgroup>` children, so a native
 * select turns into this one with the same lines:
 *
 *   <Select className="select sm" value={filter} onChange={(v) => setFilter(v)} aria-label="Filtra">
 *     <option value="">Tutto</option>
 *     <optgroup label="Fasi">{phases.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
 *   </Select>
 *
 * The button is a `role="combobox"`: `lib/keys.isTyping` counts it as typing while the list is open, so the
 * pulsantiera, the player and the editor leave it the keys; Esc closes the list and not the window under it.
 */
import { Check, ChevronDown } from "lucide-react";
import {
  Children, Fragment, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { CLOSED, flatOptions, isGroup, selectKey, type SelectItems, type SelectOption, type SelectState } from "./selectModel";
import "./Select.css";

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "value" | "defaultValue" | "onChange" | "children" | "type">;

interface Props extends Native {
  value?: string | number;
  /** Without `value`: the starting choice, then the Select keeps its own (read it with `selectValue(id)`). */
  defaultValue?: string | number;
  onChange?: (value: string) => void;
  options?: SelectItems;
  /** `<option>` and `<optgroup>` elements, as in a native select. */
  children?: ReactNode;
  /** Shown when the value is not among the options. */
  placeholder?: string;
}

/** Text of an option's children (`{i + 1} · {name}` gives one string). */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

type OptionProps = { value?: string | number; children?: ReactNode; disabled?: boolean; title?: string; label?: string };

function optionOf(el: ReactElement<OptionProps>): SelectOption {
  const p = el.props;
  const label = p.label ?? textOf(p.children);
  return { value: String(p.value ?? label), label, disabled: p.disabled || undefined, title: p.title };
}

/** `<option>` / `<optgroup>` children → options (fragments and arrays from `map` included). */
export function readOptions(children: ReactNode): SelectItems {
  const out: (SelectOption | { group: string; options: SelectOption[] })[] = [];
  const walk = (nodes: ReactNode) => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === Fragment) return walk((child.props as { children?: ReactNode }).children);
      if (child.type === "optgroup") {
        const props = child.props as { label?: string; children?: ReactNode };
        const options: SelectOption[] = [];
        Children.forEach(props.children, (o) => {
          if (isValidElement(o)) options.push(optionOf(o as ReactElement<OptionProps>));
        });
        out.push({ group: props.label ?? "", options });
      } else if (child.type === "option") out.push(optionOf(child as ReactElement<OptionProps>));
    });
  };
  walk(children);
  return out;
}

/** The value of an uncontrolled Select (`defaultValue`) by its id, as `getElementById(id).value` did. */
export const selectValue = (id: string): string => document.getElementById(id)?.dataset.value ?? "";

const LIST_MAX = 320;

export function Select({ value, defaultValue, onChange, options, children, placeholder = "—", className, disabled, id, style, ...rest }: Props) {
  const items = useMemo(() => options ?? readOptions(children), [options, children]);
  const flat = useMemo(() => flatOptions(items), [items]);
  const [own, setOwn] = useState(() => String(defaultValue ?? ""));
  const current = value !== undefined ? String(value) : own;
  const valueIndex = flat.findIndex((o) => o.value === current);
  const [state, setState] = useState<SelectState>(CLOSED);
  const stateRef = useRef(state);
  stateRef.current = state;
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const opened = useRef<{ top: number; left: number } | null>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  const base = useId();
  const listId = `${base}-list`;
  const optionId = (i: number) => `${base}-o${i}`;

  const choose = useCallback(
    (v: string | undefined) => {
      if (v === undefined || v === current) return;
      if (value === undefined) setOwn(v);
      onChange?.(v);
    },
    [current, value, onChange],
  );
  const close = useCallback(() => setState(CLOSED), []);

  // Where the list goes: under the button, above when there is more room there; fixed, in a portal.
  useLayoutEffect(() => {
    if (!state.open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    opened.current = { top: r.top, left: r.left };
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const want = Math.min(LIST_MAX, (list.current?.scrollHeight ?? LIST_MAX) + 2);
    const up = below < want && above > below;
    const room = Math.max(80, Math.min(LIST_MAX, up ? above : below));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 160) - 8));
    setPlace({ left, minWidth: r.width, maxWidth: Math.max(r.width, window.innerWidth - left - 8), maxHeight: room, ...(up ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }) });
  }, [state.open]);

  // The active option stays in view.
  useLayoutEffect(() => {
    if (!state.open || state.active < 0) return;
    document.getElementById(optionId(state.active))?.scrollIntoView({ block: "nearest" });
  });

  // Click outside, scroll of what holds it or resize: closed without a change.
  useEffect(() => {
    if (!state.open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!button.current?.contains(t) && !list.current?.contains(t)) close();
    };
    // Only a scroll that moves the button closes it: a list beside it scrolling (the report's preview) does not.
    const scrolled = (e: Event) => {
      const t = e.target;
      if (list.current?.contains(t as Node)) return;
      if (!(t === document || (t instanceof Node && button.current && t.contains(button.current)))) return;
      // A scroll that leaves the button where it was (the list's own focus, a nudge of a pixel) keeps it open.
      const r = button.current?.getBoundingClientRect();
      if (!r || !opened.current || Math.abs(r.top - opened.current.top) > 1 || Math.abs(r.left - opened.current.left) > 1) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [state.open, close]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    rest.onKeyDown?.(e);
    if (disabled) return;
    const r = selectKey(stateRef.current, flat, valueIndex, { key: e.key, altKey: e.altKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey }, performance.now());
    if (r.handled) {
      e.preventDefault();
      e.stopPropagation();
    }
    stateRef.current = r.state;
    setState(r.state);
    choose(r.choose);
  };

  const shown = valueIndex >= 0 ? flat[valueIndex].label : placeholder;
  let index = -1;
  const row = (o: SelectOption) => {
    const i = ++index;
    const chosen = i === valueIndex;
    return (
      <div
        key={`${i}:${o.value}`}
        id={optionId(i)}
        role="option"
        aria-selected={chosen}
        aria-disabled={o.disabled || undefined}
        className={`tsel-option${i === state.active ? " active" : ""}${o.disabled ? " disabled" : ""}`}
        title={o.title}
        onPointerMove={() => !o.disabled && state.active !== i && setState((s) => ({ ...s, active: i }))}
        onClick={() => {
          if (o.disabled) return;
          close();
          choose(o.value);
          button.current?.focus();
        }}
      >
        <span className="tsel-check">{chosen && <Icon icon={Check} size={14} />}</span>
        <span className="tsel-label">{o.label}</span>
      </div>
    );
  };

  return (
    <>
      <button
        {...rest}
        ref={button}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-controls={state.open ? listId : undefined}
        aria-activedescendant={state.open && state.active >= 0 ? optionId(state.active) : undefined}
        data-value={current}
        data-select-open={state.open || undefined}
        disabled={disabled}
        className={`tsel ${className ?? "select"}`}
        style={style}
        onKeyDown={onKeyDown}
        onClick={(e) => {
          rest.onClick?.(e);
          if (disabled) return;
          setState(state.open ? CLOSED : { ...CLOSED, open: true, active: valueIndex >= 0 && !flat[valueIndex].disabled ? valueIndex : flat.findIndex((o) => !o.disabled) });
        }}
      >
        <span className={`tsel-value${valueIndex < 0 ? " placeholder" : ""}`}>{shown}</span>
        <Icon icon={ChevronDown} size={14} className="tsel-chevron" />
      </button>
      {state.open &&
        createPortal(
          <div ref={list} id={listId} role="listbox" aria-label={rest["aria-label"]} className="tsel-list" style={place} onPointerDown={(e) => e.preventDefault()}>
            {items.map((item, g) =>
              isGroup(item) ? (
                <div key={`g${g}`} role="group" aria-label={item.group}>
                  <div className="tsel-group" aria-hidden>{item.group}</div>
                  {item.options.map(row)}
                </div>
              ) : (
                row(item)
              ),
            )}
            {!flat.length && <div className="tsel-empty muted">Nessuna voce</div>}
          </div>,
          document.body,
        )}
    </>
  );
}

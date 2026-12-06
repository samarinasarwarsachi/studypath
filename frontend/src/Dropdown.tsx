// PATH: StudyPath/frontend/src/Dropdown.tsx  (new file)
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './dropdown.css';

/* Custom controls that replace the browser's own <select> and <datalist> pop-ups.
   - The list always opens right under the control (never on top of it) and always shows EVERY option.
   - The chosen option is ticked, and you can open the list again at any time to change it.
   - The list is drawn on <body>, so a dialog (which scrolls) can never cut it off. */

export type DropdownOption = { value: string; label: React.ReactNode; indent?: number };

/* ---------- Where the floating list goes ---------- */
type Box = { left: number; width: number; top?: number; bottom?: number; maxHeight: number };

function useAnchor(open: boolean, anchor: React.RefObject<HTMLElement>, minWidth = 0, align: 'left' | 'right' = 'left') {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    if (!open) { setBox(null); return; }
    const place = () => {
      const el = anchor.current;
      if (!el) return;
      const r = el.getBoundingClientRect(), gap = 6, vh = window.innerHeight, vw = window.innerWidth;
      const below = vh - r.bottom - gap - 12, above = r.top - gap - 12;
      const up = below < 220 && above > below;
      const width = Math.max(r.width, minWidth);
      const wanted = align === 'right' ? r.right - width : r.left;
      const left = Math.max(8, Math.min(wanted, vw - width - 8));
      const next: Box = up
        ? { left, width, bottom: vh - r.top + gap, maxHeight: Math.max(120, Math.min(340, above)) }
        : { left, width, top: r.bottom + gap, maxHeight: Math.max(120, Math.min(340, below)) };
      setBox(prev => prev && prev.left === next.left && prev.width === next.width && prev.top === next.top && prev.bottom === next.bottom && prev.maxHeight === next.maxHeight ? prev : next);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true); // true: also when the dialog behind it scrolls
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, anchor, minWidth, align]);
  return box;
}

/** Close when the user clicks anywhere outside the control and its list. */
function useOutside(open: boolean, refs: React.RefObject<HTMLElement>[], close: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!refs.some(r => r.current?.contains(e.target as Node))) close(); };
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Keep the highlighted row visible while moving with the arrow keys. */
function useScrollActive(open: boolean, menu: React.RefObject<HTMLElement>, active: number) {
  useEffect(() => {
    if (open) menu.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, active, menu]);
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg className={'dd-chev' + (open ? ' up' : '')} width="12" height="8" viewBox="0 0 12 8" aria-hidden="true"><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

/* =============================================================================================
   Dropdown: a drop-in for <select>.   variant: 'field' (full width, in dialogs) | 'pill' (toolbar) | 'bare' (inside a search bar)
   ============================================================================================= */
export function Dropdown({ value, options, onChange, label, placeholder = 'Choose…', variant = 'field', className = '', disabled = false }: {
  value: string; options: DropdownOption[]; onChange: (v: string) => void; label: string; placeholder?: string;
  variant?: 'field' | 'pill' | 'bare'; className?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = Math.max(0, options.findIndex(o => o.value === value));
  const [active, setActive] = useState(selected);
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const id = useId();
  // The 'bare' variant sits in a small spot inside the search bar, so its list must be wider than the button, or the option names wrap letter by letter.
  const box = useAnchor(open, trigger, variant === 'bare' ? 240 : 0);
  useOutside(open, [trigger, menu], () => setOpen(false));
  useScrollActive(open, menu, active);

  const current = options.find(o => o.value === value);
  const openList = () => { if (disabled) return; setActive(selected); setOpen(true); };
  const pick = (i: number) => { const o = options[i]; if (!o) return; onChange(o.value); setOpen(false); trigger.current?.focus(); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList(); }
      return;
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive(a => Math.min(options.length - 1, a + 1)); break;
      case 'ArrowUp': e.preventDefault(); setActive(a => Math.max(0, a - 1)); break;
      case 'Home': e.preventDefault(); setActive(0); break;
      case 'End': e.preventDefault(); setActive(options.length - 1); break;
      case 'Enter': case ' ': e.preventDefault(); pick(active); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); setOpen(false); break; // closes only the list, not the dialog behind it
      case 'Tab': setOpen(false); break;
    }
  };

  return (
    <div className={`dd ${variant === 'pill' ? 'dd-toolbar' : variant} ${className}`}>
      <button ref={trigger} type="button" className={'dd-trigger' + (open ? ' open' : '')} role="combobox" aria-haspopup="listbox" aria-expanded={open}
        aria-controls={id} aria-label={label} disabled={disabled} onClick={() => (open ? setOpen(false) : openList())} onKeyDown={onKeyDown}>
        <span className={'dd-value' + (current ? '' : ' ph')}>{current ? current.label : placeholder}</span>
        <Chevron open={open} />
      </button>
      {open && box && createPortal(
        <div ref={menu} id={id} className={'dd-menu' + (variant === 'bare' ? ' dd-menu--wide' : '')} role="listbox" aria-label={label} style={box}>
          {options.map((o, i) => (
            <div key={o.value} role="option" aria-selected={o.value === value} data-active={i === active}
              className={'dd-opt' + (o.value === value ? ' on' : '') + (i === active ? ' act' : '')} style={{ paddingLeft: 12 + (o.indent ?? 0) * 18 }}
              onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => pick(i)}>
              <span className="dd-tick" aria-hidden="true">{o.value === value ? '✓' : ''}</span>
              <span className="dd-text">{o.label}</span>
            </div>
          ))}
        </div>, document.body)}
    </div>
  );
}

/* =============================================================================================
   FieldCombobox: type a field OR pick one from the list.
   The full list opens every time you click it, even when a field is already chosen (the browser's
   <datalist> only showed the options that matched the text, so after choosing one it showed just that one).
   The list narrows down only while you type. Anything you type that is not in the list can be used as a new field.
   ============================================================================================= */
export type FieldGroup = { group: string; items: string[] };
type Row = { kind: 'group'; label: string } | { kind: 'opt'; value: string } | { kind: 'new'; value: string };

export function FieldCombobox({ value, onChange, groups, placeholder, label }: { value: string; onChange: (v: string) => void; groups: FieldGroup[]; placeholder?: string; label: string }) {
  const [open, setOpen] = useState(false), [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const wrap = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const box = useAnchor(open, wrap);
  useOutside(open, [wrap, menu], () => setOpen(false));

  const needle = value.trim().toLowerCase();
  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    const filtering = typed && needle !== '';
    let exact = false;
    for (const g of groups) {
      const items = filtering ? g.items.filter(x => x.toLowerCase().includes(needle)) : g.items;
      if (!items.length) continue;
      out.push({ kind: 'group', label: g.group });
      items.forEach(x => { if (x.toLowerCase() === needle) exact = true; out.push({ kind: 'opt', value: x }); });
    }
    if (filtering && !exact) out.unshift({ kind: 'new', value: value.trim() });
    return out;
  }, [groups, typed, needle, value]);

  useScrollActive(open, menu, active);
  const selectable = (i: number) => rows[i] && rows[i].kind !== 'group';
  const step = (from: number, dir: 1 | -1) => { for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (selectable(i)) return i; return from; };
  const openList = () => { setTyped(false); setOpen(true); setActive(-1); };
  const choose = (v: string) => { onChange(v); setTyped(false); setOpen(false); };

  // Highlight the chosen field when the list opens, so it is easy to see and to change.
  useEffect(() => {
    if (!open) return;
    const i = rows.findIndex(r => r.kind === 'opt' && r.value.toLowerCase() === needle);
    setActive(i >= 0 ? i : typed ? rows.findIndex(r => r.kind !== 'group') : -1);
  }, [open, typed, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) { if (e.key === 'ArrowDown') { e.preventDefault(); openList(); } return; }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive(a => step(a, 1)); break;
      case 'ArrowUp': e.preventDefault(); setActive(a => step(a, -1)); break;
      case 'Enter': { const r = rows[active]; if (r && r.kind !== 'group') { e.preventDefault(); choose(r.value); } else setOpen(false); break; }
      case 'Escape': e.preventDefault(); e.stopPropagation(); setOpen(false); break;
      case 'Tab': setOpen(false); break;
    }
  };

  return (
    <div className={'dd field fc' + (open ? ' open' : '')} ref={wrap}>
      <input ref={input} className="fc-input" value={value} placeholder={placeholder} role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={id} aria-label={label}
        autoComplete="off" maxLength={80}
        onFocus={openList} onClick={() => { if (!open) openList(); }} onKeyDown={onKeyDown}
        onChange={e => { onChange(e.target.value); setTyped(true); setOpen(true); }} />
      <button type="button" className="fc-chev" tabIndex={-1} aria-label={open ? 'Close the field list' : 'Show all fields'}
        onMouseDown={e => e.preventDefault()} onClick={() => { if (open) setOpen(false); else { openList(); input.current?.focus(); } }}>
        <Chevron open={open} />
      </button>
      {open && box && createPortal(
        <div ref={menu} id={id} className="dd-menu" role="listbox" aria-label={label} style={box}>
          {rows.map((r, i) => r.kind === 'group'
            ? <div key={'g' + r.label} className="dd-group" role="presentation">{r.label}</div>
            : (
              <div key={(r.kind === 'new' ? 'n' : 'o') + r.value} role="option" aria-selected={r.kind === 'opt' && r.value.toLowerCase() === needle} data-active={i === active}
                className={'dd-opt' + (r.kind === 'opt' && r.value.toLowerCase() === needle ? ' on' : '') + (i === active ? ' act' : '') + (r.kind === 'new' ? ' new' : '')}
                onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => choose(r.value)}>
                <span className="dd-tick" aria-hidden="true">{r.kind === 'opt' && r.value.toLowerCase() === needle ? '✓' : ''}</span>
                <span className="dd-text">{r.kind === 'new' ? <>Use “{r.value}” as a new field</> : r.value}</span>
              </div>
            ))}
          {rows.length === 0 && <div className="dd-empty">No fields yet</div>}
        </div>, document.body)}
    </div>
  );
}

/* =============================================================================================
   ActionMenu: the "⋯" button on a card, with Edit / Delete (or any actions) in a list under it.
   ============================================================================================= */
export type MenuAction = { label: string; onClick: () => void; danger?: boolean };

export function ActionMenu({ name, actions }: { name: string; actions: MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const box = useAnchor(open, trigger, 150, 'right');
  useOutside(open, [trigger, menu], () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('keydown', esc, true);
    return () => document.removeEventListener('keydown', esc, true);
  }, [open]);
  return (
    <div className="action-menu">
      <button ref={trigger} type="button" className={'am-trigger' + (open ? ' open' : '')} aria-label={`More options for ${name}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(o => !o)}>⋯</button>
      {open && box && createPortal(
        <div ref={menu} id={id} className="dd-menu am-menu" role="menu" style={{ ...box, maxHeight: undefined }}>
          {actions.map(a => (
            <button key={a.label} type="button" role="menuitem" className={'am-item' + (a.danger ? ' danger' : '')} onClick={() => { setOpen(false); a.onClick(); }}>{a.label}</button>
          ))}
        </div>, document.body)}
    </div>
  );
}
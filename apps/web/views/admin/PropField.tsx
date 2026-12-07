'use client';

import React from 'react';
import type { PropDef, SectionDef, SectionSlot, SelectOption } from '@/lib/cms/sectionRegistry';
import {
  readHeroInfoItems, readHeroActionDrafts, HERO_INFO_ICONS,
  MAX_HERO_INFO_ITEMS, MAX_HERO_ACTIONS,
  type HeroInfoItem, type HeroAction,
} from '@/lib/cms/heroPanel';
import { CTA_STYLES, CTA_ICONS, CTA_RELS } from '@/lib/content/ctaSchema';

/**
 * Shared property-field chrome for the Page Builder's properties panel
 * (Stage 04 Task A + F).
 *
 * Extracted from AdminPageLayoutEditor for two reasons:
 *
 *  1. `helpText` previously rendered in only 3 of 9 property-editor branches,
 *     so a declared help string on a `text` property — the type
 *     `quick-access.kicker` uses — never reached the DOM. One shell now
 *     produces the label, the description and their ARIA association, so no
 *     branch can omit them and none can duplicate them.
 *
 *  2. It makes the panel testable. The editor selects a block only in a click
 *     handler, so a static render never includes the properties panel; the
 *     reference false pass in this project was a test that asserted on the
 *     editor's SOURCE TEXT because it could not reach the DOM. These exports
 *     can be rendered directly.
 *
 * The `featured` and `image` types stay in the editor: they need its media and
 * article pickers. They use `PropFieldShell` for identical chrome.
 */

export function propFieldIds(blockId: string, propKey: string): { id: string; helpId: string } {
  const id = `prop-${blockId}-${propKey}`;
  return { id, helpId: `${id}-help` };
}

/**
 * Guidance for a property whose `requires` prerequisites are not yet filled in.
 * Returns null when satisfied or undeclared.
 *
 * Guidance only: the field stays editable and a stored value is never
 * discarded, because a dependency is routinely unsatisfied mid-edit.
 */
export function unmetDependency(slot: SectionSlot, prop: PropDef, def?: SectionDef): string | null {
  if (!prop.requires?.length) return null;
  const missing = prop.requires.filter((k) => {
    const v = slot.props[k];
    return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  });
  if (missing.length === 0) return null;
  const labels = missing.map((k) => def?.editableProps.find((p) => p.key === k)?.label ?? k);
  return `Takes effect once ${labels.join(' and ')} ${labels.length > 1 ? 'are' : 'is'} set.`;
}

interface ShellProps {
  blockId: string;
  prop: PropDef;
  unmet: string | null;
  /** Checkbox-style controls put the label after the control. */
  labelPosition?: 'before' | 'after';
  className?: string;
  children: React.ReactNode;
}

/** Label + control + description, with the description wired to the control. */
export function PropFieldShell({ blockId, prop, unmet, labelPosition = 'before', className = 'space-y-1', children }: ShellProps) {
  const { id, helpId } = propFieldIds(blockId, prop.key);
  const label = (
    <label htmlFor={id} className={labelPosition === 'after' ? 'text-xs text-stone-700' : 'text-[10px] font-mono uppercase text-stone-500'}>
      {prop.label}
    </label>
  );
  const description = prop.helpText || unmet ? (
    <p id={helpId} className="text-[10px] text-stone-400 leading-snug">
      {prop.helpText}
      {prop.helpText && unmet ? ' ' : null}
      {unmet ? <span className="text-amber-600">{unmet}</span> : null}
    </p>
  ) : null;

  if (labelPosition === 'after') {
    return (
      <div className={className}>
        <div className="flex items-center gap-2">{children}{label}</div>
        {description}
      </div>
    );
  }
  return <div className={className}>{label}{children}{description}</div>;
}

/** Whether the shell should emit `aria-describedby` for this property. */
export function describedBy(blockId: string, prop: PropDef, unmet: string | null): string | undefined {
  return prop.helpText || unmet ? propFieldIds(blockId, prop.key).helpId : undefined;
}

/**
 * Numeric property control.
 *
 * WHAT WENT WRONG WITHOUT IT. `max` was an HTML attribute and nothing else: a
 * browser does not stop you TYPING past it, and the handler stored
 * `Number(e.target.value)` unclamped. So an out-of-range number reached the
 * slot, `saveDraft` rejected the WHOLE layout server-side (`must be at most
 * N`), and the Builder reported that in a toast that cleared itself after six
 * seconds. The draft kept its old value, and the next Publish put that old
 * value live — the page looked like it was ignoring the setting when the
 * setting had never been stored at all. Plan & Watch sat at 6 through three
 * consecutive publishes that way.
 *
 * THE RULE NOW. What reaches the slot is always inside the declared range, so
 * a numeric bound can no longer fail a save. Typing is not fought — the raw
 * text stays on screen while an amber line names the value that will actually
 * be stored — and the field settles onto the stored number when it loses
 * focus, so the panel never ends up stating something the layout does not say.
 *
 * An EMPTY field is treated as mid-edit rather than as zero. It used to store
 * `Number('') === 0`, which silently turned "I am retyping this" into "show no
 * articles"; blurring an empty field now restores what is stored. Typing an
 * explicit `0` still means zero.
 */
export function numberBounds(prop: PropDef): { min: number; max: number } {
  return { min: prop.min ?? 0, max: prop.max ?? 99 };
}

/**
 * The value a typed string will actually be stored as, or `null` for "store
 * nothing" — an empty or unparseable field, which is mid-edit, not a number.
 *
 * Exported so the clamp can be asserted directly. The panel renders through
 * `renderToStaticMarkup` in tests, which cannot fire a change event, and a
 * clamp that is only reachable through an event handler is a clamp no test can
 * reach. Matches `numProp`'s rounding so the editor and the resolver agree on
 * what a given input means.
 */
export function clampPropNumber(prop: PropDef, raw: string): number | null {
  if (raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const { min, max } = numberBounds(prop);
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * The amber line shown while the typed text is outside the declared range, or
 * null when it is inside it (or not a number yet).
 */
export function numberRangeNote(prop: PropDef, raw: string): string | null {
  const { min, max } = numberBounds(prop);
  const n = raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(n) || (n >= min && n <= max)) return null;
  return `Allowed range is ${min}–${max}. ${clampPropNumber(prop, raw)} will be saved.`;
}

function NumberField({ blockId, slot, prop, def, onChange }: SimpleFieldProps) {
  const { min, max } = numberBounds(prop);

  const stored = slot.props[prop.key];
  const storedStr = stored === undefined || stored === null ? '' : String(stored);
  const [raw, setRaw] = React.useState(storedStr);

  /*
    Re-sync when the panel moves to a different block or property. Adjusted
    during render — React's documented alternative to a sync effect — so the
    control can never paint one block's number under another block's label.
  */
  const identity = `${slot.id}:${prop.key}`;
  const showing = React.useRef(identity);
  if (showing.current !== identity) {
    showing.current = identity;
    setRaw(storedStr);
  }

  const rangeNote = numberRangeNote(prop, raw);
  const outOfRange = rangeNote !== null;

  const unmet = unmetDependency(slot, prop, def);
  /*
    Both messages ride the shell's existing description slot, so they are
    announced through the same `aria-describedby` the help text already uses
    and no caller needs a new prop.
  */
  const note = [unmet, rangeNote].filter(Boolean).join(' ') || null;
  const { id } = propFieldIds(blockId, prop.key);

  return (
    <PropFieldShell blockId={blockId} prop={prop} unmet={note}>
      <input
        id={id}
        type="number"
        value={raw}
        min={min}
        max={max}
        aria-invalid={outOfRange || undefined}
        aria-describedby={describedBy(blockId, prop, note)}
        className={`w-full p-2 bg-stone-50 border rounded text-xs ${outOfRange ? 'border-amber-400' : 'border-stone-200'}`}
        onChange={(e) => {
          const next = e.target.value;
          setRaw(next);
          const value = clampPropNumber(prop, next);
          if (value === null) return; // empty or unparseable: mid-edit, not zero
          onChange(prop.key, value);
        }}
        onBlur={() => setRaw(storedStr)}
      />
    </PropFieldShell>
  );
}

interface SimpleFieldProps {
  blockId: string;
  slot: SectionSlot;
  prop: PropDef;
  def?: SectionDef;
  /**
   * MON-02 widened the value from `string | number | boolean` to `unknown`.
   *
   * `infoItems` and `ctaList` are ARRAY-valued, and `SectionSlot.props` has
   * always been `Record<string, unknown>` stored as JSON, so the narrow union
   * was describing the three types that existed rather than the storage. It is
   * widened in one place; every existing caller still passes one of the three.
   */
  onChange: (key: string, value: unknown) => void;
}

/**
 * Every property type except `featured` and `image`. Returns null for those two
 * so the editor can render its picker-backed variants with the same chrome.
 */
export function SimplePropField({ blockId, slot, prop, def, onChange }: SimpleFieldProps) {
  if (prop.type === 'featured' || prop.type === 'image') return null;

  /*
    MON-02 — the two repeater controls, handled before the string-shaped
    branches below because their value is an array and `String(val)` would
    render it as `[object Object]`.
  */
  if (prop.type === 'infoItems') {
    return <InfoItemsField blockId={blockId} slot={slot} prop={prop} def={def} onChange={onChange} />;
  }
  if (prop.type === 'ctaList') {
    return <CtaListField blockId={blockId} slot={slot} prop={prop} def={def} onChange={onChange} />;
  }
  /* Its own component because it keeps local state; hooks cannot live in a branch. */
  if (prop.type === 'number') {
    return <NumberField blockId={blockId} slot={slot} prop={prop} def={def} onChange={onChange} />;
  }

  const val = slot.props[prop.key];
  const strVal = val === undefined || val === null ? '' : String(val);
  const unmet = unmetDependency(slot, prop, def);
  const { id } = propFieldIds(blockId, prop.key);
  const described = describedBy(blockId, prop, unmet);
  const base = 'w-full p-2 bg-stone-50 border border-stone-200 rounded text-xs';

  if (prop.type === 'boolean') {
    /**
     * FIX-02 — an ABSENT boolean shows the registry's default, not `false`.
     *
     * `checked={!!val}` was right while every boolean property defaulted to
     * off. FIX-02 introduces several that default to ON — "Show category
     * filters", "Show the archive link" — and those are absent from every
     * layout stored before it. The checkbox would have rendered unticked while
     * the live page showed the filters, so the panel would have been stating
     * the opposite of the truth, and ticking then unticking the box would have
     * looked like a no-op while actually turning a visible control off.
     *
     * Reading `defaultProps` is the same resolution the renderer performs for a
     * missing property, so the panel and the page now agree.
     */
    const fallback = Boolean(def?.defaultProps?.[prop.key]);
    const checked = typeof val === 'boolean' ? val : fallback;
    return (
      <PropFieldShell blockId={blockId} prop={prop} unmet={unmet} labelPosition="after">
        <input id={id} type="checkbox" checked={checked} aria-describedby={described}
          className="rounded border-stone-300"
          onChange={(e) => onChange(prop.key, e.target.checked)} />
      </PropFieldShell>
    );
  }

  if (prop.type === 'select') {
    /**
     * HOME-02.05 - an options-SOURCED select needs an explicit empty choice.
     *
     * Its options come from managed data, and "no filter" is a legitimate and
     * common value for every one of them. Without a blank option a native
     * select would DISPLAY the first category while the stored value is '',
     * i.e. show a filter that is not applied - and an editor who then saved
     * without touching the field would be saving a state they never chose.
     *
     * A hand-authored `select` (layout, selectionPolicy) always has a real
     * default and is unaffected.
     */
    const options = prop.options ?? [];
    const withEmpty = prop.optionsSource
      ? [{ value: '', label: '— Any —' }, ...options]
      : options;
    return (
      <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
        <select id={id} value={strVal} aria-describedby={described} className={base}
          onChange={(e) => onChange(prop.key, e.target.value)}>
          {withEmpty.map((opt: SelectOption) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </PropFieldShell>
    );
  }

  /**
   * HOME-02.05 / HOME-02.06 - several managed values, stored as one
   * comma-joined string.
   *
   * A checkbox list rather than a native multiple-select: the values are
   * article-type LABELS an editor recognises ("Rules & Format", "How to
   * Watch"), a multi-select needs ctrl-click to deselect and gives no hint that
   * it is multi, and this panel is narrow. The stored shape is the same one
   * `featuredIds` uses, so `idListProp` - the resolvers' own reader - reads it
   * with no new parsing anywhere.
   *
   * An EMPTY selection is meaningful, not missing: it means "do not narrow by
   * this field". The help text on each property says what that implies.
   */
  if (prop.type === 'multiselect') {
    const selected = strVal.split(',').map((v) => v.trim()).filter(Boolean);
    const options = prop.options ?? [];
    const toggle = (value: string) => {
      const next = selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value];
      onChange(prop.key, next.join(','));
    };
    return (
      <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
        {options.length === 0 ? (
          <p className="text-[10px] text-stone-400 italic">No options available.</p>
        ) : (
          <div
            id={id}
            role="group"
            aria-describedby={described}
            className="max-h-40 overflow-y-auto space-y-1 p-2 bg-stone-50 border border-stone-200 rounded"
          >
            {options.map((opt: SelectOption) => {
              const optId = `${id}-${opt.value.replace(/[^a-zA-Z0-9]+/g, '-')}`;
              return (
                <div key={opt.value} className="flex items-center gap-2">
                  <input
                    id={optId}
                    type="checkbox"
                    checked={selected.includes(opt.value)}
                    className="rounded border-stone-300"
                    onChange={() => toggle(opt.value)}
                  />
                  <label htmlFor={optId} className="text-xs text-stone-700">{opt.label}</label>
                </div>
              );
            })}
          </div>
        )}
      </PropFieldShell>
    );
  }

  if (prop.type === 'textarea' || prop.type === 'richtext') {
    return (
      <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
        <textarea id={id} value={strVal} rows={3} aria-describedby={described}
          className={`${base} resize-y`}
          onChange={(e) => onChange(prop.key, e.target.value)} />
      </PropFieldShell>
    );
  }

  if (prop.type === 'color') {
    return (
      <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
        <input id={id} type="color" value={strVal || '#000000'} aria-describedby={described}
          className="w-10 h-8 rounded border border-stone-200 cursor-pointer"
          onChange={(e) => onChange(prop.key, e.target.value)} />
      </PropFieldShell>
    );
  }

  // text / url — the branch that previously dropped its declared help text.
  return (
    <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
      <input id={id} type={prop.type === 'url' ? 'url' : 'text'} value={strVal}
        placeholder={prop.type === 'url' ? 'https://... or /path/' : ''}
        aria-describedby={described} className={base}
        onChange={(e) => onChange(prop.key, e.target.value)} />
    </PropFieldShell>
  );
}

/* ── MON-02: repeater controls ──────────────────────────────────── */

const rowBox = 'rounded border border-stone-200 bg-stone-50/70 p-2 space-y-2';
const miniBtn = 'px-2 py-0.5 text-[11px] rounded border border-stone-300 text-stone-700 disabled:opacity-40';
const fieldBase = 'w-full p-2 bg-white border border-stone-200 rounded text-xs';
const tinyLabel = 'block text-[10px] font-mono uppercase text-stone-500 mb-0.5';

/**
 * MON-05 — the hero button's colour control.
 *
 * The SAME shape as the promotional banner's: named swatches first because an
 * operator picking a brand colour should not have to know its hex, a native
 * colour well for anything else, and a text box for a value pasted from a
 * brand sheet. It COMMITS only a complete six-digit hex, so a half-typed
 * `#B31` never reaches the stored props and never produces a save error the
 * operator did not cause.
 */
const HERO_SWATCHES: readonly { hex: string; name: string }[] = [
  { hex: '#D4A757', name: 'NFR gold' },
  { hex: '#B3122B', name: 'Crimson' },
  { hex: '#0F1115', name: 'Ink' },
  { hex: '#8B5E3C', name: 'Saddle brown' },
  { hex: '#1B3A5C', name: 'Navy' },
  { hex: '#FFFFFF', name: 'White' },
];

function HeroColorField({
  id, label, value, fallback, onChange,
}: {
  id: string;
  label: string;
  value?: string;
  fallback: string;
  onChange: (hex: string | undefined) => void;
}) {
  const current = value?.trim() ?? '';
  const complete = /^#[0-9a-fA-F]{6}$/.test(current);
  return (
    <div>
      <label className={tinyLabel} htmlFor={id}>{label}</label>
      <div className="flex flex-wrap items-center gap-1">
        {HERO_SWATCHES.map((s) => (
          <button
            key={s.hex}
            type="button"
            title={`${s.name} (${s.hex})`}
            aria-label={`${label}: ${s.name}`}
            aria-pressed={complete && current.toLowerCase() === s.hex.toLowerCase()}
            onClick={() => onChange(s.hex)}
            className={`h-5 w-5 rounded-sm border ${
              complete && current.toLowerCase() === s.hex.toLowerCase()
                ? 'border-stone-900 ring-1 ring-stone-900'
                : 'border-stone-300'
            }`}
            style={{ backgroundColor: s.hex }}
          />
        ))}
        <input
          id={id}
          type="color"
          className="h-5 w-7 cursor-pointer rounded-sm border border-stone-300 bg-white p-0"
          value={complete ? current : fallback}
          onChange={(e) => onChange(e.target.value)}
        />
        <input
          type="text"
          aria-label={`${label} hex value`}
          className="w-[5.5rem] rounded border border-stone-200 bg-white p-1 font-mono text-[10px]"
          placeholder={fallback}
          value={current}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (raw === '') { onChange(undefined); return; }
            if (/^#[0-9a-fA-F]{6}$/.test(raw)) onChange(raw);
          }}
        />
        {complete && (
          <button type="button" className="text-[10px] text-stone-500 hover:underline" onClick={() => onChange(undefined)}>
            Default
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * MON-02 — add, edit, remove and REORDER the hero's information items.
 *
 * Reordering is two buttons per row rather than drag-and-drop, deliberately.
 * The properties panel is a narrow column inside a scrolling pane, drag targets
 * in it are awkward with a mouse and unusable with a keyboard, and §10 asks for
 * reordering to work — not for it to be draggable. Two buttons are operable by
 * keyboard, by touch and by a screen reader with no extra code.
 *
 * WHAT IS STORED is the array of `{ label, value, icon? }` that
 * `heroInfoItemSchema` describes — the same objects the validator parses on save
 * and `HeroInfoPanel` renders. A blank new row is written as empty strings and
 * is dropped by the reader until it has both halves, so an operator can add a
 * row and fill it in without the page breaking in between. The SAVE path is
 * strict, so an item left half-finished is reported rather than silently
 * published: that is why the control warns inline.
 */
function InfoItemsField({ blockId, slot, prop, def, onChange }: SimpleFieldProps) {
  const items = readHeroInfoItemDrafts(slot.props[prop.key]);
  const unmet = unmetDependency(slot, prop, def);
  const { id } = propFieldIds(blockId, prop.key);
  const described = describedBy(blockId, prop, unmet);
  const cap = prop.max ?? MAX_HERO_INFO_ITEMS;

  const write = (next: HeroInfoItem[]) => onChange(prop.key, next);
  const patch = (i: number, p: Partial<HeroInfoItem>) =>
    write(items.map((it, j) => (j === i ? { ...it, ...p } : it)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    write(next);
  };

  return (
    <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
      <div id={id} role="group" aria-describedby={described} className="space-y-2">
        {items.length === 0 && (
          <p className="text-[10px] text-stone-400 italic">No items yet.</p>
        )}
        {items.map((item, i) => (
          <div key={i} className={rowBox}>
            <div className="flex items-center gap-1">
              <span className="text-[10px] font-mono uppercase text-stone-500 mr-auto">Item {i + 1}</span>
              <button type="button" className={miniBtn} disabled={i === 0}
                onClick={() => move(i, -1)} aria-label={`Move item ${i + 1} up`}>↑</button>
              <button type="button" className={miniBtn} disabled={i === items.length - 1}
                onClick={() => move(i, 1)} aria-label={`Move item ${i + 1} down`}>↓</button>
              <button type="button" className="px-2 py-0.5 text-[11px] text-rose-600 hover:underline"
                onClick={() => write(items.filter((_, j) => j !== i))}>Remove</button>
            </div>
            <div>
              <label className={tinyLabel} htmlFor={`${id}-${i}-label`}>Label</label>
              <input id={`${id}-${i}-label`} className={fieldBase} value={item.label}
                onChange={(e) => patch(i, { label: e.target.value })} />
            </div>
            <div>
              <label className={tinyLabel} htmlFor={`${id}-${i}-value`}>Value</label>
              <input id={`${id}-${i}-value`} className={fieldBase} value={item.value}
                onChange={(e) => patch(i, { value: e.target.value })} />
            </div>
            <div>
              <label className={tinyLabel} htmlFor={`${id}-${i}-icon`}>Icon (optional)</label>
              <select id={`${id}-${i}-icon`} className={fieldBase} value={item.icon ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  const next = items.map((it, j) => {
                    if (j !== i) return it;
                    const copy = { ...it };
                    if (v) copy.icon = v as HeroInfoItem['icon']; else delete copy.icon;
                    return copy;
                  });
                  write(next);
                }}>
                <option value="">None</option>
                {HERO_INFO_ICONS.map((ic) => <option key={ic} value={ic}>{ic}</option>)}
              </select>
            </div>
            {(!item.label.trim() || !item.value.trim()) && (
              <p className="text-[10px] text-amber-600">
                Both a label and a value are needed. An incomplete item is not shown on the page.
              </p>
            )}
          </div>
        ))}
        {items.length < cap && (
          <button type="button" className={miniBtn}
            /*
              MON-06 — the approved panel's first two cells are a date and a
              time, so a new row arrives carrying that icon instead of none.
              The operator can change it; they just do not have to.
            */
            onClick={() => write([...items, {
              label: '', value: '',
              ...(items.length === 0 ? { icon: 'calendar' as const }
                : items.length === 1 ? { icon: 'clock' as const } : {}),
            }])}>
            Add an item
          </button>
        )}
      </div>
    </PropFieldShell>
  );
}

/**
 * MON-02 — up to two independently configurable hero buttons.
 *
 * Each row writes a `heroActionSchema` object, so the label cap, the URL-safety
 * rule, the icon catalogue, the new-tab flag and the `rel` vocabulary are the
 * project's shared CTA definitions rather than a hero-specific copy. The
 * `enabled` checkbox is what §10 asks for: it takes the button off the page
 * while keeping the destination and label the operator configured, instead of
 * making them retype it to switch the button back on.
 */
function CtaListField({ blockId, slot, prop, def, onChange }: SimpleFieldProps) {
  const buttons = readHeroActionDrafts(slot.props[prop.key]);
  const unmet = unmetDependency(slot, prop, def);
  const { id } = propFieldIds(blockId, prop.key);
  const described = describedBy(blockId, prop, unmet);
  const cap = prop.max ?? MAX_HERO_ACTIONS;

  const write = (next: HeroAction[]) => onChange(prop.key, next);
  const patch = (i: number, p: Partial<HeroAction>) =>
    write(buttons.map((b, j) => (j === i ? { ...b, ...p } : b)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= buttons.length) return;
    const next = [...buttons];
    [next[i], next[j]] = [next[j], next[i]];
    write(next);
  };
  /** An unused colour stores NOTHING — never an empty string the schema refuses. */
  const setButtonHex = (i: number, key: 'bg' | 'fg', hex: string | undefined) =>
    write(buttons.map((b, j) => {
      if (j !== i) return b;
      const copy = { ...b };
      if (hex) copy[key] = hex; else delete copy[key];
      return copy;
    }));

  return (
    <PropFieldShell blockId={blockId} prop={prop} unmet={unmet}>
      <div id={id} role="group" aria-describedby={described} className="space-y-2">
        {buttons.length === 0 && <p className="text-[10px] text-stone-400 italic">No buttons yet.</p>}
        {buttons.map((b, i) => (
          <div key={i} className={rowBox}>
            <div className="flex items-center gap-1">
              <label className="flex items-center gap-1.5 text-[11px] text-stone-700 mr-auto">
                <input type="checkbox" className="rounded border-stone-300"
                  checked={b.enabled !== false}
                  onChange={(e) => patch(i, { enabled: e.target.checked })} />
                Button {i + 1} enabled
              </label>
              <button type="button" className={miniBtn} disabled={i === 0}
                onClick={() => move(i, -1)} aria-label={`Move button ${i + 1} up`}>↑</button>
              <button type="button" className={miniBtn} disabled={i === buttons.length - 1}
                onClick={() => move(i, 1)} aria-label={`Move button ${i + 1} down`}>↓</button>
              <button type="button" className="px-2 py-0.5 text-[11px] text-rose-600 hover:underline"
                onClick={() => write(buttons.filter((_, j) => j !== i))}>Remove</button>
            </div>
            <div>
              <label className={tinyLabel} htmlFor={`${id}-${i}-label`}>Label</label>
              <input id={`${id}-${i}-label`} className={fieldBase} value={b.label}
                onChange={(e) => patch(i, { label: e.target.value })} />
            </div>
            <div>
              <label className={tinyLabel} htmlFor={`${id}-${i}-href`}>Destination URL</label>
              <input id={`${id}-${i}-href`} className={fieldBase} value={b.href}
                placeholder="https://… or /path/"
                onChange={(e) => patch(i, { href: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={tinyLabel} htmlFor={`${id}-${i}-style`}>Style</label>
                <select id={`${id}-${i}-style`} className={fieldBase} value={b.style ?? 'primary'}
                  onChange={(e) => patch(i, { style: e.target.value as HeroAction['style'] })}>
                  {CTA_STYLES.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className={tinyLabel} htmlFor={`${id}-${i}-icon`}>Icon</label>
                <select id={`${id}-${i}-icon`} className={fieldBase} value={b.icon ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    write(buttons.map((x, j) => {
                      if (j !== i) return x;
                      const copy = { ...x };
                      if (v) copy.icon = v as HeroAction['icon']; else delete copy.icon;
                      return copy;
                    }));
                  }}>
                  <option value="">None</option>
                  {CTA_ICONS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className={tinyLabel} htmlFor={`${id}-${i}-rel`}>Link relationship</label>
                <select id={`${id}-${i}-rel`} className={fieldBase} value={b.rel ?? 'normal'}
                  onChange={(e) => patch(i, { rel: e.target.value as HeroAction['rel'] })}>
                  {CTA_RELS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div className="flex items-end">
                <label className="flex items-center gap-1.5 text-[11px] text-stone-700">
                  <input type="checkbox" className="rounded border-stone-300"
                    checked={!!b.newTab} onChange={(e) => patch(i, { newTab: e.target.checked })} />
                  New tab
                </label>
              </div>
            </div>
            {/* MON-05 — per-button colour, matching the promotional banner's. */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <HeroColorField
                id={`${id}-${i}-bg`}
                label="Button colour"
                value={b.bg}
                fallback="#D4A757"
                onChange={(hex) => setButtonHex(i, 'bg', hex)}
              />
              <HeroColorField
                id={`${id}-${i}-fg`}
                label="Label colour"
                value={b.fg}
                fallback="#0F1115"
                onChange={(hex) => setButtonHex(i, 'fg', hex)}
              />
            </div>
            {(b.bg || b.fg) && (
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-stone-500">Preview:</span>
                <span
                  className="inline-flex items-center rounded-sm px-3 py-1.5 text-[11px] font-semibold tracking-wide"
                  style={{ backgroundColor: b.bg ?? '#D4A757', color: b.fg ?? '#0F1115' }}
                >
                  {b.label.trim() || 'Button label'}
                </span>
              </div>
            )}

            {/*
              MON-03A ISSUE 02 — say WHICH half is missing, and say that an
              untouched row costs nothing.

              A row with neither field filled in is an empty slot, not an
              error: the service skips it and the page renders no button, so
              an operator who adds a row by accident can simply leave it or
              press Remove. A row with exactly one half filled in is an
              unfinished button and will be refused by name at save time, so
              it is called out here first.
            */}
            {(() => {
              const hasLabel = b.label.trim() !== '';
              const hasHref = b.href.trim() !== '';
              if (!hasLabel && !hasHref) {
                return (
                  <p className="text-[10px] text-stone-400 italic">
                    Empty — this button is ignored. Fill in both fields, or press Remove.
                  </p>
                );
              }
              if (!hasHref) {
                return <p className="text-[10px] text-amber-600">A destination URL is required before this button can be saved.</p>;
              }
              if (!hasLabel) {
                return <p className="text-[10px] text-amber-600">A label is required before this button can be saved.</p>;
              }
              return null;
            })()}
          </div>
        ))}
        {buttons.length < cap && (
          <button type="button" className={miniBtn}
            onClick={() => write([...buttons, { label: '', href: '' }])}>
            Add a button
          </button>
        )}
      </div>
    </PropFieldShell>
  );
}

/**
 * The EDITOR's reader for information items: keeps half-finished rows.
 *
 * `readHeroInfoItems` drops an item without both halves, which is right for the
 * public page and wrong for the form — an operator who adds a row and types the
 * label would watch the row vanish on the next keystroke. So the editor parses
 * loosely and the renderer parses strictly, and the inline warning above tells
 * the operator which of their rows is not yet publishable.
 */
function readHeroInfoItemDrafts(raw: unknown): HeroInfoItem[] {
  if (!Array.isArray(raw)) return readHeroInfoItems(raw);
  return raw.slice(0, MAX_HERO_INFO_ITEMS).map((v) => {
    const o = (v ?? {}) as Record<string, unknown>;
    const item: HeroInfoItem = {
      label: typeof o.label === 'string' ? o.label : '',
      value: typeof o.value === 'string' ? o.value : '',
    };
    if (typeof o.icon === 'string' && (HERO_INFO_ICONS as readonly string[]).includes(o.icon)) {
      item.icon = o.icon as HeroInfoItem['icon'];
    }
    return item;
  });
}

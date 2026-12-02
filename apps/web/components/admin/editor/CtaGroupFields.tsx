'use client';

import React from 'react';
import type { ContentBlock } from '../../../types';
import {
  CTA_ALIGNMENTS, CTA_ICONS, CTA_RELS, CTA_SIZES, CTA_STYLES,
  MAX_CTAS_PER_GROUP, isSafeCtaHref, type Cta,
} from '../../../lib/content/ctaSchema';

/**
 * GB-02.03 / GB-02.04 — the CTA group's field editor.
 *
 * Every control maps to exactly one property of `ctaSchema`, and the
 * vocabularies are IMPORTED from it rather than restated: a new style or icon
 * appears here the moment it is added to the schema, and this form can never
 * offer a value the server would reject.
 *
 * URL feedback is live and advisory. The authoritative check is `isSafeCtaHref`
 * on the server, and the same function runs here so the author is told before
 * they save rather than after — but a save is never blocked by this component,
 * because client-side validation is a courtesy and the service is the gate.
 */

const inp = 'w-full p-1.5 bg-white border border-stone-200 rounded-xs text-xs';
const lbl = 'block text-[9px] font-mono uppercase text-stone-500 mb-0.5';

type CtaGroup = Extract<ContentBlock, { type: 'ctaGroup' }>;

export const CtaGroupFields: React.FC<{
  block: CtaGroup;
  onChange: (next: ContentBlock) => void;
}> = ({ block, onChange }) => {
  const buttons: Cta[] = block.buttons ?? [];

  const setButton = (i: number, patch: Partial<Cta>) =>
    onChange({ ...block, buttons: buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)) });

  const removeButton = (i: number) =>
    onChange({ ...block, buttons: buttons.filter((_, j) => j !== i) });

  const move = (i: number, dir: -1 | 1) => {
    const next = [...buttons];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    onChange({ ...block, buttons: next });
  };

  return (
    <div className="space-y-2 rounded-xs border border-stone-200 bg-stone-50/70 p-2">
      {/* Group-level: alignment and width apply to the row, not to one button. */}
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className={lbl} htmlFor="cta-align">Alignment</label>
          <select
            id="cta-align"
            className={inp}
            value={block.align ?? 'left'}
            onChange={(e) => onChange({ ...block, align: e.target.value as CtaGroup['align'] })}
          >
            {CTA_ALIGNMENTS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-stone-700">
          <input
            type="checkbox"
            checked={block.fullWidth === true}
            onChange={(e) => onChange({ ...block, fullWidth: e.target.checked || undefined })}
            className="rounded border-stone-300"
          />
          Full-width buttons
        </label>
        <span className="ml-auto text-[10px] font-mono text-ink-muted">
          {buttons.length}/{MAX_CTAS_PER_GROUP} buttons
        </span>
      </div>

      {buttons.map((b, i) => {
        const hrefOk = isSafeCtaHref(b.href);
        return (
          <div key={i} className="space-y-1.5 rounded-xs border border-stone-200 bg-white p-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono uppercase text-stone-400">Button {i + 1}</span>
              <div className="ml-auto flex items-center gap-1">
                {i > 0 && (
                  <button type="button" onClick={() => move(i, -1)} className="text-[11px] text-stone-400 hover:text-stone-700" title="Move up">&uarr;</button>
                )}
                {i < buttons.length - 1 && (
                  <button type="button" onClick={() => move(i, 1)} className="text-[11px] text-stone-400 hover:text-stone-700" title="Move down">&darr;</button>
                )}
                {buttons.length > 1 && (
                  <button type="button" onClick={() => removeButton(i)} className="text-[11px] text-rose-500 hover:text-rose-700" title="Remove">&times;</button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={lbl} htmlFor={`cta-label-${i}`}>Label</label>
                <input id={`cta-label-${i}`} className={inp} value={b.label} maxLength={80}
                  onChange={(e) => setButton(i, { label: e.target.value })} />
              </div>
              <div>
                <label className={lbl} htmlFor={`cta-href-${i}`}>Destination</label>
                <input
                  id={`cta-href-${i}`}
                  className={`${inp} ${b.href && !hrefOk ? 'border-rose-400' : ''}`}
                  value={b.href}
                  placeholder="https://… or /internal/path/"
                  aria-invalid={b.href ? !hrefOk : undefined}
                  onChange={(e) => setButton(i, { href: e.target.value })}
                />
              </div>
            </div>
            {b.href && !hrefOk && (
              <p className="text-[10px] text-rose-700">
                Use an https:// address, an internal /path/, or a #fragment. Insecure http:// and protocol-relative
                addresses are refused.
              </p>
            )}

            <div className="grid grid-cols-4 gap-2">
              <div>
                <label className={lbl} htmlFor={`cta-style-${i}`}>Style</label>
                <select id={`cta-style-${i}`} className={inp} value={b.style ?? 'primary'}
                  onChange={(e) => setButton(i, { style: e.target.value as Cta['style'] })}>
                  {CTA_STYLES.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className={lbl} htmlFor={`cta-size-${i}`}>Size</label>
                <select id={`cta-size-${i}`} className={inp} value={b.size ?? 'md'}
                  onChange={(e) => setButton(i, { size: e.target.value as Cta['size'] })}>
                  {CTA_SIZES.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className={lbl} htmlFor={`cta-icon-${i}`}>Icon</label>
                <select id={`cta-icon-${i}`} className={inp} value={b.icon ?? ''}
                  onChange={(e) => setButton(i, { icon: (e.target.value || undefined) as Cta['icon'] })}>
                  <option value="">none</option>
                  {CTA_ICONS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className={lbl} htmlFor={`cta-rel-${i}`}>Link type</label>
                {/*
                  Owner decision D01: `normal` is the default and stays the
                  default. An ordinary editorial link to a broadcaster keeps its
                  link equity; the paid options exist for when a button really is
                  an affiliate or sponsored placement.
                */}
                <select id={`cta-rel-${i}`} className={inp} value={b.rel ?? 'normal'}
                  onChange={(e) => setButton(i, { rel: e.target.value as Cta['rel'] })}>
                  {CTA_RELS.map((v) => <option key={v} value={v}>{v === 'normal' ? 'normal (editorial)' : v}</option>)}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <label className="flex items-center gap-1.5 text-[11px] text-stone-700">
                <input
                  type="checkbox"
                  checked={b.newTab === true}
                  onChange={(e) => setButton(i, { newTab: e.target.checked || undefined })}
                  className="rounded border-stone-300"
                />
                Open in a new tab
              </label>
              <div className="flex-1 min-w-[12rem]">
                <label className={lbl} htmlFor={`cta-aria-${i}`}>Accessible label (optional)</label>
                <input id={`cta-aria-${i}`} className={inp} value={b.ariaLabel ?? ''} maxLength={160}
                  placeholder="Only if the visible label needs more context"
                  onChange={(e) => setButton(i, { ariaLabel: e.target.value || undefined })} />
              </div>
            </div>
          </div>
        );
      })}

      {buttons.length < MAX_CTAS_PER_GROUP && (
        <button
          type="button"
          onClick={() => onChange({ ...block, buttons: [...buttons, { label: 'Button', href: '/' }] })}
          className="px-2 py-1 text-[11px] font-semibold rounded-xs border border-stone-300 text-stone-700 hover:bg-white"
        >
          + Add button
        </button>
      )}
      <p className="text-[10px] text-stone-500">
        Add another CTA group elsewhere in the content if you need more than {MAX_CTAS_PER_GROUP} buttons.
      </p>
    </div>
  );
};

'use client';

import React, { useState } from 'react';
import { MediaPickerModal, type SelectedMediaData } from './MediaPickerModal';

/**
 * FIX-01 — the shared image field: preview, Select / Change / Remove, ALT text,
 * and the manual-URL escape hatch, in one place.
 *
 * WHY A FIELD AND NOT A SECOND PICKER. The chooser itself is
 * `MediaPickerModal`, unchanged — the same Media Library, the same
 * `/api/admin/media/upload/` workflow, the same rights badges and the same
 * search that the Article Editor, the Page Builder and Site Settings use. What
 * every one of those callers has had to write for itself is the surrounding
 * FIELD: the thumbnail, the Change and Remove buttons, and the ALT input. The
 * Global Blocks editor had none of it and shipped a bare "Image URL" text box
 * instead, which is the owner-reported defect.
 *
 * So this adds no storage mechanism, no upload path and no second library. It
 * is the missing wrapper, and it is shared so the next caller does not inline a
 * fourth copy of the same three buttons.
 *
 * MANUAL URLs REMAIN FIRST-CLASS. `url` is a plain string in, plain string out:
 * a block whose image was typed by hand keeps that value, shows it in the
 * preview, and stays editable through "Edit the URL by hand". Nothing here
 * requires a Media Library row to exist behind the value, because existing
 * Global Blocks point at `/assets/images/...` paths that have none.
 */

export interface MediaFieldValue {
  url: string;
  alt: string;
}

interface MediaFieldProps {
  /** Label for the image control itself. */
  label: string;
  value: MediaFieldValue;
  onChange: (next: MediaFieldValue) => void;
  disabled?: boolean;
  /** Label for the ALT input. Shown only once an image is chosen. */
  altLabel?: string;
  helpText?: string;
  /** Stable prefix for the two inputs' ids, so the labels associate correctly. */
  idPrefix: string;
}

const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';
const inp = 'w-full p-2 bg-stone-50 border border-stone-200 rounded text-xs';

/** What "remove the image" means: no URL, and no ALT describing a gone picture. */
export const EMPTY_MEDIA: MediaFieldValue = { url: '', alt: '' };

/**
 * Apply a Media Library selection to the field's current value.
 *
 * THE ONE RULE WORTH STATING: the asset's own ALT text is used only to FILL AN
 * EMPTY field, never to replace a sentence an editor has written. An asset's
 * ALT describes the picture in general; this one describes it in this block's
 * context, and the two are routinely different. The Article Editor already
 * makes exactly this distinction — picking an asset there does not overwrite
 * article-specific ALT text — and `MediaPickerModal` says so in its own help
 * panel, so a different rule here would make the same chooser behave two ways.
 *
 * Exported and pure so the rule is testable without driving the DOM.
 */
export function mergeSelectedMedia(current: MediaFieldValue, media: Pick<SelectedMediaData, 'url' | 'altText'>): MediaFieldValue {
  return {
    url: media.url,
    alt: current.alt.trim() ? current.alt : (media.altText || ''),
  };
}

export const MediaField: React.FC<MediaFieldProps> = ({
  label, value, onChange, disabled = false, altLabel = 'Image alt text', helpText, idPrefix,
}) => {
  const [picking, setPicking] = useState(false);
  const [manual, setManual] = useState(false);

  const onSelect = (media: SelectedMediaData) => {
    onChange(mergeSelectedMedia(value, media));
    setPicking(false);
  };

  return (
    <div className="space-y-2">
      <div>
        <span className={lbl}>{label}</span>
        {value.url ? (
          <div className="group relative overflow-hidden rounded border border-stone-200 bg-stone-100">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={value.url} alt={value.alt || 'Selected image preview'} className="h-28 w-full object-contain" />
            {!disabled && (
              <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/0 opacity-0 transition-all group-hover:bg-black/40 group-hover:opacity-100 focus-within:bg-black/40 focus-within:opacity-100">
                <button type="button" onClick={() => setPicking(true)}
                  className="rounded bg-white px-2.5 py-1 text-[10px] font-semibold text-stone-800 shadow">Change</button>
                <button type="button" onClick={() => onChange(EMPTY_MEDIA)}
                  className="rounded bg-rose-600 px-2.5 py-1 text-[10px] font-semibold text-white shadow">Remove</button>
              </div>
            )}
          </div>
        ) : (
          <button type="button" disabled={disabled} onClick={() => setPicking(true)}
            className="flex h-16 w-full items-center justify-center gap-2 rounded border-2 border-dashed border-stone-200 text-stone-400 transition-colors hover:border-[#D4A757] hover:text-[#D4A757] disabled:opacity-50">
            <span className="text-lg leading-none">+</span>
            <span className="text-[11px]">Select image from Media Library</span>
          </button>
        )}
        {helpText && <p className="mt-1 text-[10px] leading-snug text-stone-400">{helpText}</p>}
      </div>

      {value.url && (
        <div>
          <label className={lbl} htmlFor={`${idPrefix}-alt`}>{altLabel}</label>
          <input id={`${idPrefix}-alt`} className={inp} value={value.alt} disabled={disabled}
            placeholder="Describe the image for screen readers"
            onChange={(e) => onChange({ ...value, alt: e.target.value })} />
        </div>
      )}

      {!disabled && (
        <div>
          <button type="button" onClick={() => setManual((m) => !m)}
            className="text-[10px] text-stone-500 underline hover:text-stone-800">
            {manual ? 'Hide the URL field' : 'Edit the URL by hand'}
          </button>
          {manual && (
            <div className="mt-1">
              <label className={lbl} htmlFor={`${idPrefix}-url`}>Image URL or path</label>
              <input id={`${idPrefix}-url`} className={inp} value={value.url} placeholder="/assets/images/… or https://…"
                onChange={(e) => onChange({ ...value, url: e.target.value })} />
            </div>
          )}
        </div>
      )}

      <MediaPickerModal isOpen={picking} onClose={() => setPicking(false)} onSelect={onSelect} />
    </div>
  );
};

export default MediaField;

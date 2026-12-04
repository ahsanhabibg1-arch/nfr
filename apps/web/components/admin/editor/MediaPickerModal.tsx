'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AdminModal } from '../AdminModal';
import { listMediaForPickerAction } from '../../../app/admin/media-actions';
import type { MediaRow } from '../../../lib/cms/mediaService';

export interface SelectedMediaData {
  /**
   * The Media Library asset id, when the selection came from the library.
   *
   * Optional because the picker also accepts a custom URL, which has no record
   * behind it. Callers that need a durable REFERENCE — rather than a copied
   * URL — require this and should refuse a selection without it. Added for
   * PM-03; existing callers that only read `url` are unaffected.
   */
  id?: string;
  url: string;
  seoTitle: string;
  altText: string;
  caption: string;
  credit: string;
  rightsStatus: 'Staff Photo' | 'Editorial Pool' | 'PRCA Archive' | 'Licensed Creative' | 'Unresolved';
  /**
   * MON-01-PRO — what the asset IS, and what is known about it.
   *
   * `kind` lets a caller that asked for a video refuse an image without
   * re-deriving the answer from a URL extension. The four metadata fields are
   * what §6 needs to show the actual dimensions and file size beside its
   * recommendation — and they are OPTIONAL because a custom URL has no record
   * behind it, which §6 requires be reported as unknown rather than guessed.
   *
   * Existing callers read only `url` and `altText` and are unaffected.
   */
  kind?: 'image' | 'video';
  width?: number;
  height?: number;
  bytes?: number;
  mimeType?: string;
}

interface MediaPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (media: SelectedMediaData) => void;
  publishedOnly?: boolean;
  /**
   * MON-01-PRO — restrict the library to one kind of asset.
   *
   * `'image'` (the default) is EXACTLY the previous behaviour, because every
   * asset in the library was an image until video upload existed. A caller
   * configuring a video banner passes `'video'` and sees only videos, which is
   * what stops an operator selecting a JPEG for a `<video>` element and then
   * wondering why the banner is blank.
   */
  kind?: 'image' | 'video' | 'any';
}

// Map the asset's confirmed license to the article's image-rights field. An asset
// with UNCONFIRMED rights maps to 'Unresolved' so the existing publication gate
// (and the Batch 05 media rights gate) both correctly block publishing.
function toRights(row: MediaRow): SelectedMediaData['rightsStatus'] {
  if (!row.rightsConfirmed && row.storageProvider !== 'legacy-local') return 'Unresolved';
  switch (row.licenseType) {
    case 'OWNED': return 'Staff Photo';
    case 'LICENSED': return 'Licensed Creative';
    case 'PERMISSION_GRANTED': return 'Editorial Pool';
    default: return 'Licensed Creative';
  }
}

export const MediaPickerModal: React.FC<MediaPickerModalProps> = ({ isOpen, onClose, onSelect, publishedOnly = false, kind = 'image' }) => {
  const [assets, setAssets] = useState<MediaRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [useCustom, setUseCustom] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async (q: string) => {
    setLoading(true); setError(null);
    const r = await listMediaForPickerAction(q, publishedOnly);
    if (r.ok) {
      /*
        Filtered in the browser rather than in the query: the picker already
        fetches one page of at most sixty rows, and adding a parameter to the
        shared server action would change a function three other editors call.
      */
      const rows = kind === 'any' ? r.rows : r.rows.filter((row) => row.kind === kind);
      setAssets(rows);
      setSelectedId((currentId) => rows.some((row) => row.id === currentId) ? currentId : (rows[0]?.id ?? null));
    } else setError(r.error);
    setLoading(false);
  };
  useEffect(() => { if (isOpen) load(''); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [isOpen, kind]);

  if (!isOpen) return null;
  const current = assets.find((a) => a.id === selectedId) || null;

  const onUpload = async (files: FileList) => {
    setUploading(true); setError(null);
    for (const f of Array.from(files)) {
      const fd = new FormData(); fd.append('file', f);
      const res = await fetch('/api/admin/media/upload/', { method: 'POST', body: fd });
      const j = await res.json().catch(() => ({ ok: false, error: 'Upload failed' }));
      if (!j.ok) { setError(j.error || 'Upload failed'); break; }
    }
    setUploading(false);
    await load(search);
  };

  const apply = () => {
    if (!publishedOnly && useCustom && customUrl.trim()) {
      /*
        §6 — a hand-typed URL carries NO metadata, and none is invented. The
        editor reports the dimensions as unknown rather than printing a zero.
      */
      onSelect({
        url: customUrl.trim(), seoTitle: 'Editorial Image', altText: '', caption: '', credit: '',
        rightsStatus: 'Unresolved', kind: kind === 'video' ? 'video' : 'image',
      });
    } else if (current) {
      onSelect({
        id: current.id,
        url: current.url, seoTitle: current.seoTitle || current.title || '', altText: current.altText || '',
        caption: current.caption || '', credit: current.credit || '', rightsStatus: toRights(current),
        kind: current.kind,
        ...(current.width ? { width: current.width } : {}),
        ...(current.height ? { height: current.height } : {}),
        ...(current.bytes ? { bytes: current.bytes } : {}),
        ...(current.mimeType ? { mimeType: current.mimeType } : {}),
      });
    }
    onClose();
  };

  return (
    <AdminModal isOpen title={publishedOnly ? 'Choose a published image' : kind === 'video' ? 'Select promotional video' : 'Select Featured Editorial Media & Verify Rights'} onClose={onClose} maxWidth="3xl"
      footerActions={<div className="flex gap-2"><button onClick={onClose} className="px-3 py-1.5 border border-stone-300 rounded-xs text-xs">Cancel</button><button onClick={apply} disabled={(publishedOnly || !useCustom) && !current} className="px-3.5 py-1.5 bg-[#0F1115] text-[#D4A757] text-xs font-semibold rounded-xs disabled:opacity-50">Use this image</button></div>}>
      <div className="space-y-4 font-sans text-xs">
        <div className="p-3 bg-stone-50 border border-stone-200 rounded-xs text-stone-600">
          {publishedOnly ? 'Choose a published image from the Media Library.' : <>Pick an asset from the database-backed library. Assets with <strong>unconfirmed usage rights</strong> cannot be published — confirm their license in the Media Library first. Article-specific ALT text remains editable on the article and is not overwritten globally.</>}
        </div>
        {error && <div className="p-2 bg-rose-50 border border-rose-200 text-rose-700 rounded-xs">{error}</div>}

        <div className="flex items-center gap-2">
          <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') load(search); }} placeholder="Search library…" className="min-w-0 flex-1 px-3 py-2 text-xs border border-stone-300 rounded-xs" />
          <button onClick={() => load(search)} className="px-3 py-2 border border-stone-300 rounded-xs">Search</button>
          {!publishedOnly && <>
            <button onClick={() => fileRef.current?.click()} disabled={uploading} className="px-3 py-2 bg-[#0F1115] text-[#D4A757] rounded-xs font-semibold disabled:opacity-50">{uploading ? 'Uploading…' : '+ Upload'}</button>
            <input ref={fileRef} type="file" accept={kind === 'video' ? 'video/mp4,video/webm' : kind === 'any' ? 'image/jpeg,image/png,image/webp,video/mp4,video/webm' : 'image/jpeg,image/png,image/webp'} multiple hidden onChange={(e) => e.target.files && onUpload(e.target.files)} />
          </>}
        </div>

        {!publishedOnly && <label className="flex items-center gap-2 cursor-pointer text-stone-800 font-medium pb-2 border-b border-stone-200">
          <input type="checkbox" checked={useCustom} onChange={(e) => setUseCustom(e.target.checked)} /> Provide a custom image URL instead
        </label>}

        {!publishedOnly && useCustom ? (
          <div className="space-y-2 p-4 bg-stone-50 border border-stone-200 rounded-xs">
            <label className="block text-xs font-mono uppercase text-stone-500">Image URL</label>
            <input type="text" placeholder="https://…" value={customUrl} onChange={(e) => setCustomUrl(e.target.value)} className="w-full px-3 py-2 text-xs border border-stone-300 rounded-xs" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {customUrl && <img src={customUrl} alt="preview" className="mt-2 h-48 w-full rounded-xs border border-stone-300 bg-stone-100 object-contain" />}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-7 grid min-w-0 self-start content-start grid-cols-2 lg:grid-cols-3 auto-rows-max gap-2.5 max-h-64 sm:max-h-[26rem] overflow-y-auto p-1 pr-2">
              {loading && <div className="col-span-full text-center text-stone-400 py-10">Loading…</div>}
              {!loading && assets.length === 0 && <div className="col-span-full text-center text-stone-400 py-10">{publishedOnly ? 'No published images found.' : kind === 'video' ? 'No videos in the library yet. Upload an MP4 or WebM above.' : 'No assets. Upload one above.'}</div>}
              {assets.map((a) => {
                const isSelected = selectedId === a.id;
                return (
                  <button
                    type="button"
                    key={a.id}
                    onClick={() => setSelectedId(a.id)}
                    aria-pressed={isSelected}
                    title={a.title || a.filename}
                    className={`group text-left cursor-pointer border-2 rounded-xs overflow-hidden relative bg-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5E3C] ${
                      isSelected ? 'border-[#D4A757] ring-2 ring-[#D4A757]/30' : 'border-stone-200 hover:border-stone-400'
                    }`}
                  >
                    <div className="h-28 w-full bg-stone-900 overflow-hidden relative">
                      {/*
                        MON-01-PRO — a VIDEO has no thumbnail, and none is
                        fabricated. The upload pipeline does not extract a frame
                        (that would need a transcoder), so the tile says what the
                        asset is instead of showing a broken image. The operator
                        chooses a poster separately, which is the control that
                        actually decides what a reader sees first.
                      */}
                      {a.kind === 'video' ? (
                        <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#D4A757]">
                          <svg viewBox="0 0 24 24" aria-hidden="true" className="h-7 w-7" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                          <span className="font-mono text-[9px] uppercase tracking-wider">{a.mimeType?.replace('video/', '') ?? 'video'}</span>
                        </span>
                      ) : (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={a.thumbUrl}
                          alt={a.altText ?? a.filename}
                          className="block w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          loading="lazy"
                        />
                      )}
                      {!a.rightsConfirmed && a.storageProvider !== 'legacy-local' && (
                        <span className="absolute top-1 left-1 text-[9px] font-mono px-1 bg-rose-600 text-white rounded">RIGHTS?</span>
                      )}
                      {isSelected && (
                        <span aria-hidden="true" className="absolute top-1 right-1 w-5 h-5 rounded-full bg-[#D4A757] text-[#0F1115] text-[11px] font-bold flex items-center justify-center shadow">
                          ✓
                        </span>
                      )}
                    </div>
                    <span className="px-2 py-1.5 text-[11px] leading-snug font-semibold text-stone-900 line-clamp-2 min-h-[2.6rem] wrap-anywhere">
                      {a.title || a.filename}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="min-w-0 md:col-span-5">
              {current ? (
                <div className="space-y-2">
                  {current.kind === 'video' ? (
                    <video
                      src={current.url}
                      muted
                      loop
                      playsInline
                      controls
                      preload="metadata"
                      className="h-48 w-full rounded-xs border border-stone-200 bg-stone-900 object-contain"
                    />
                  ) : (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={current.thumbUrl} alt={current.altText ?? current.filename} className="h-48 w-full rounded-xs border border-stone-200 bg-stone-100 object-contain" />
                  )}
                  <p className="wrap-anywhere text-[11px] text-stone-600"><strong>{current.title || current.filename}</strong></p>
                  <p className="text-[11px] text-stone-500">
                    {/*
                      §6 — "do not pretend metadata is available when it cannot
                      be determined". A video upload records no dimensions, so
                      this says so rather than printing `null×null`.
                    */}
                    {current.width && current.height ? `${current.width}×${current.height}` : 'dimensions not recorded'}
                    {' · '}{current.licenseType.replace('_', ' ')} · {current.rightsConfirmed ? 'rights confirmed' : 'rights unconfirmed'}
                  </p>
                  {current.credit && <p className="text-[11px] text-stone-500">Credit: {current.credit}</p>}
                </div>
              ) : <div className="text-stone-400 text-center py-8">Select an asset</div>}
            </div>
          </div>
        )}
      </div>
    </AdminModal>
  );
};

export default MediaPickerModal;

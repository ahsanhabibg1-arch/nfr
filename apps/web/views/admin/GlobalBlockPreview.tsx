'use client';

import React, { useState } from 'react';
import type { GlobalBlockRow } from '@/lib/cms/globalBlockService';
import { GlobalBlockShell } from '@/components/public/GlobalBlockRenderer';
import type { ValidatedGlobalBlockBody } from '@/lib/content/articleBlockSchema';

/**
 * GB-02.07 — preview, through the REAL public presentation.
 *
 * It renders `GlobalBlockShell`, the same component the public site uses, so
 * what an administrator approves is what a visitor gets — including the CTA
 * styling, the heading levels and the image treatment. A bespoke preview is how
 * a CMS comes to show something the site does not.
 *
 * AUTHORISATION comes from where this lives, not from a token: it is inside the
 * admin dashboard, behind `requireUser()` on the route and `cms.access` on the
 * module, and the draft content was already delivered to the authorised admin
 * page as part of `listGlobalBlocks()`. Nothing here fetches, nothing here is
 * routable, and no public URL renders it — so an unpublished draft cannot be
 * reached, let alone indexed.
 *
 * PREVIEW IS READ-ONLY. It takes the row as a prop and calls no action, so it
 * cannot modify the live version.
 */

export const GlobalBlockPreview: React.FC<{ block: GlobalBlockRow }> = ({ block }) => {
  const [which, setWhich] = useState<'draft' | 'published'>('draft');
  const body = (which === 'draft' ? block.draftBody : block.publishedBody) as ValidatedGlobalBlockBody[];
  const hasPublished = block.publishedBody.length > 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-xs">
        <div role="group" aria-label="Preview version" className="inline-flex rounded border border-stone-300 overflow-hidden">
          <button
            type="button"
            onClick={() => setWhich('draft')}
            aria-pressed={which === 'draft'}
            className={`px-3 py-1 ${which === 'draft' ? 'bg-[#0F1115] text-[#D4A757]' : 'bg-white text-stone-600'}`}
          >
            Draft
          </button>
          <button
            type="button"
            onClick={() => setWhich('published')}
            aria-pressed={which === 'published'}
            disabled={!hasPublished}
            className={`px-3 py-1 ${which === 'published' ? 'bg-[#0F1115] text-[#D4A757]' : 'bg-white text-stone-600'} disabled:opacity-40`}
          >
            Published
          </button>
        </div>
        <span className="text-[11px] text-stone-500">
          {which === 'draft'
            ? 'What Publish will make live.'
            : hasPublished ? 'What visitors see right now.' : 'Nothing is published yet.'}
        </span>
      </div>

      {block.legacyUrlWarning && (
        <p className="rounded border border-rose-300 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-900">
          {block.legacyUrlWarning}
        </p>
      )}

      {/*
        Rendered on the cream page background the public site uses, so the dark
        CTA band and the light message strip are judged against the surface they
        will actually sit on rather than against the admin's white panel.
      */}
      <div className="rounded border border-stone-300 bg-[#F7F3EA] overflow-hidden" data-testid="gb-preview">
        {body.length === 0
          ? <p className="px-4 py-8 text-center text-xs text-stone-500">No content in this version.</p>
          : <GlobalBlockShell block={{ id: block.id, type: block.type, body, mediaUrl: block.mediaUrl, mediaAlt: block.mediaAlt }} />}
      </div>

      <p className="text-[10px] text-stone-500">
        Preview is read-only and is not reachable from any public URL.
      </p>
    </div>
  );
};

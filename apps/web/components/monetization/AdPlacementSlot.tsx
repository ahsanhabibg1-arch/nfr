import React from 'react';
import { AD_DELIVERY_IMPLEMENTED } from '@/lib/monetization/config';
import { getActiveAdPlacements } from '@/lib/monetization/publicMonetization';

/**
 * Public ad placement container (Batch 08 §9/§10/§25).
 *
 * NFR-FINAL-01.02 / Workstream C — renders NOTHING while advertisement
 * delivery is unimplemented. The container below reserves space against layout
 * shift, which is the right thing to do for an ad that is about to load and the
 * wrong thing to do for an ad that does not exist: with no script to fill it,
 * the markup published a dashed, empty "Ad space reserved" panel into the
 * article body on the live site.
 *
 * The guard is repeated here as well as in `getActiveAdPlacements` so that no
 * future caller can reach this markup by supplying placements another way. The
 * JSX is kept rather than deleted: it is the layout real units will use.
 */
export async function AdPlacementSlot({ pageScope }: { pageScope: string }) {
  if (!AD_DELIVERY_IMPLEMENTED) return null;
  const placements = await getActiveAdPlacements(pageScope);
  if (placements.length === 0) return null;
  return (
    <>
      {placements.map((p) => (
        <aside
          key={p.id}
          className="w-full my-6 flex flex-col items-center justify-center p-4 border border-dashed border-stone-300 bg-[#F7F3EA]/60 rounded-sm text-center"
          aria-label="Advertisement"
          data-ad-slot={p.slot}
        >
          <div className="text-[10px] tracking-widest uppercase font-mono text-stone-500 mb-1">Advertisement</div>
          <div className={`w-full ${p.responsive ? 'max-w-4xl' : 'max-w-[728px]'} min-h-[90px] flex items-center justify-center bg-white/70 border border-stone-200 text-stone-400 text-xs font-sans`}>
            Ad space reserved · {p.name}
          </div>
        </aside>
      ))}
    </>
  );
}

export default AdPlacementSlot;

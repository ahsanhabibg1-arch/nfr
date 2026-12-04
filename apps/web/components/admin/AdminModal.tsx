'use client';

import React, { useEffect, useId, useRef } from 'react';

interface AdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footerActions?: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | 'workspace';
  className?: string;
  /**
   * MON-01-PRO — let the dialog's content own its own layout.
   *
   * The body is normally a padded, vertically scrolling column, which is right
   * for a form and wrong for a three-column workspace: the workspace needs each
   * of its columns to scroll independently, and a scroll container around all
   * three is exactly what made the Global Blocks editor an endless single
   * scroll. Passing a body class REPLACES that padded column, so the caller can
   * make the body a flex row of its own height.
   *
   * Omitted everywhere else, so every existing dialog is unchanged.
   */
  bodyClassName?: string;
}

export const AdminModal: React.FC<AdminModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  footerActions,
  maxWidth = 'lg',
  className = '',
  bodyClassName,
}) => {
  const titleId = useId();
  const subtitleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.body.style.overflow = 'unset';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  // Move focus into the dialog when it opens and back to the opener when it closes.
  // Keyed on isOpen only, so re-renders with a new onClose don't steal focus from fields.
  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => opener?.focus?.();
  }, [isOpen]);

  if (!isOpen) return null;

  const maxWidthClass = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '3xl': 'max-w-3xl',
    /**
     * §2 — "approximately 95% viewport width and height".
     *
     * A width, not a `max-w-*` step: the workspace is a three-column editor and
     * a 48rem dialog cannot hold one. `max-w-[1800px]` keeps it from stretching
     * absurdly on an ultrawide display.
     */
    workspace: 'w-[95vw] max-w-[1800px]',
  }[maxWidth];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className={`relative ${maxWidth === 'workspace' ? 'h-[95vh] max-h-[95vh]' : 'w-full max-h-[90vh]'} ${maxWidthClass} ${className} bg-white border border-stone-300 rounded-sm shadow-2xl flex flex-col text-stone-900 overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between p-5 border-b border-stone-200 bg-stone-50/70">
          <div>
            <h2 id={titleId} className="text-base font-serif font-bold text-stone-900">
              {title}
            </h2>
            {subtitle && (
              <p id={subtitleId} className="text-xs text-ink-muted font-sans mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1 text-ink-muted hover:text-stone-700 transition-colors rounded-xs"
            type="button"
            aria-label="Close dialog"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body — a padded scrolling column by default; the caller may replace it. */}
        <div className={bodyClassName ?? 'p-5 overflow-y-auto space-y-4 text-xs font-sans text-stone-700'}>
          {children}
        </div>

        {/* Footer */}
        {footerActions && (
          <div className="p-4 bg-stone-50 border-t border-stone-200 flex items-center justify-end gap-2.5">
            {footerActions}
          </div>
        )}
      </div>
    </div>
  );
};

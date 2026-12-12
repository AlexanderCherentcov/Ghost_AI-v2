'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '@/lib/utils';
import { useFloatingPanel } from './useFloatingPanel';

// Кастомный select. Список рисуется в document.body: у оболочки кабинета
// overflow:hidden, и меню «Чат / Картинка / Видео / Музыка» у нижнего края
// обрезалось, пункты не нажимались.
export function CustomSelect<T extends string>({
  value, onChange, options, direction = 'up',
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; icon?: React.ReactNode }>;
  direction?: 'up' | 'down';
}) {
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef, rect } = useFloatingPanel(open, direction);

  useEffect(() => {
    function handler(e: PointerEvent) {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [triggerRef, panelRef]);

  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <div className="relative min-w-0 flex-1 sm:flex-none">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between gap-1.5 px-3 py-[7px] min-h-11 rounded-[9px] border text-[13px] font-semibold transition-all hover:border-[var(--accent-border)] flex-shrink-0 w-full sm:w-auto touch-manipulation"
        style={{ background: 'var(--panel-glass)', borderColor: 'rgba(148,163,184,.2)', color: 'var(--text-primary)' }}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {current.icon && <span className="flex-shrink-0 opacity-70">{current.icon}</span>}
          <span>{current.label}</span>
        </span>
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" className="opacity-40 ml-0.5 flex-shrink-0">
          <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
        </svg>
      </button>
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {open && rect && (
            <motion.div
              ref={panelRef}
              initial={{ opacity: 0, y: rect.direction === 'up' ? 4 : -4, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: rect.direction === 'up' ? 4 : -4, scale: 0.97 }}
              transition={{ duration: 0.12 }}
              className="fixed z-[80] rounded-xl overflow-hidden shadow-xl"
              style={{
                left: rect.left, minWidth: '160px', maxWidth: 'calc(100vw - 24px)', maxHeight: rect.maxHeight, overflowY: 'auto',
                background: 'var(--panel-glass-sidebar)', border: '1px solid var(--panel-glass-border)', WebkitBackdropFilter: 'blur(14px)', backdropFilter: 'blur(14px)', touchAction: 'pan-y', overscrollBehavior: 'contain',
                ...(rect.direction === 'up' ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
              }}
            >
              {options.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => { onChange(opt.value); setOpen(false); }}
                  className={cn(
                    'w-full text-left px-3 py-2 min-h-11 text-[12px] flex items-center gap-2 transition-colors hover:bg-[var(--accent-dim)] touch-manipulation',
                    value === opt.value ? 'text-accent' : ''
                  )}
                  style={value !== opt.value ? { color: 'var(--text-primary)' } : {}}
                >
                  {opt.icon && <span className="flex-shrink-0 opacity-70">{opt.icon}</span>}
                  <span className="flex-1">{opt.label}</span>
                  {value === opt.value && (
                    <svg width="11" height="11" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                      <path d="M3.5 10.5l5 5L17 6"/>
                    </svg>
                  )}
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

'use client';


import type { UpgradeInfo } from '@/components/ui/LimitPopup';
import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { CasperCoin } from '@/components/icons';
import { cn, planAtLeast } from '@/lib/utils';
import { api, type ChatModelOption } from '@/lib/api';
import { modelIcon } from '@/lib/model-icons';
import { useFloatingPanel } from './useFloatingPanel';

// Иконка модели в белом чипе — большинство SVG-лого брендов (claude/deepseek/perplexity —
// однотонная заливка, sora/kling — используют белый в градиенте) нечитаемы на тёмной
// панели дропдауна без подложки; мокап (Chat.dc.html, am.hasLogo) явно кладёт их на
// белый фон с небольшим скруглением. «Авто» — по прямому указанию Александра тоже мозг
// (GhostLine думает сам), тот же чёрный SVG и та же белая подложка, что у остальных
// моделей без собственного лого — без подложки чёрная заливка была бы не видна на тёмном фоне.
export function ModelIcon({ id, size }: { id: string; size: number }) {
  return (
    <span
      className="rounded-sm bg-white flex items-center justify-center flex-shrink-0 overflow-hidden"
      style={{ width: size, height: size }}
    >
      <img src={modelIcon(id)} alt="" className="w-full h-full object-contain" style={{ padding: 1 }} />
    </span>
  );
}

// Пилюля выбора модели чата — реальный список с бэкенда (GET /plans → models.chat),
// «Авто» первым пунктом. Раньше здесь было два фиктивных пункта «Стандарт/Про»,
// выбор которых ни на что не влиял — preferredModel игнорировался диспетчером.
export function ModelPill({
  model, setModel, userPlan, onUpgradeRequired,
}: {
  model: string;
  setModel: (id: string) => void;
  userPlan?: string;
  onUpgradeRequired?: (info?: UpgradeInfo) => void;
}) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<ChatModelOption[]>([]);
  // Список моделей чата обычно длиннее того, что помещается фиксированной высотой
  // (было 360px без учёта реального места на экране) — та же беда и тот же фикс,
  // что в ModelSelect.tsx (видео/картинки): портал в document.body + позиционирование
  // по rect триггера, открываем туда, где реально больше места, см. useFloatingPanel.
  const { triggerRef, panelRef, rect } = useFloatingPanel(open, 'up');

  useEffect(() => {
    // «Стандартный чат» (llama-3.1-fast) — единственный бесплатный явный выбор.
    // Прятать его нельзя: «Авто» платный, и без этого пункта новый пользователь
    // с нулевым балансом не может отправить ни одного сообщения.
    api.payments.plans()
      .then((data) => setOptions(data.models.chat))
      .catch(() => {});
  }, []);

  useEffect(() => {
    function handler(e: PointerEvent) {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [triggerRef, panelRef]);

  const current = options.find((o) => o.id === model) ?? options.find((o) => o.id === 'auto');

  function costLabel(opt: ChatModelOption): React.ReactNode {
    if (opt.id === 'auto') {
      // «Авто» подбирает модель динамически — cost с бэкенда это МИНИМУМ
      // (AUTO_MIN_COST), а не фикс. цена, поэтому «от N», а не голое число.
      return (
        <span className="flex items-center gap-0.5 text-[10px] ml-1 opacity-70" style={{ color: 'var(--accent)' }}>
          от {opt.cost}<CasperCoin size={10} />
        </span>
      );
    }
    if (opt.cost === 0) return null; // бесплатная модель — без бейджа
    // Платные модели чата списывают Caspers на всех тарифах одинаково — без
    // бесплатной дневной квоты и исключений даже для ULTRA.
    return (
      <span className="flex items-center gap-0.5 text-[10px] ml-1" style={{ color: 'var(--accent)' }}>
        {opt.cost}<CasperCoin size={10} />
      </span>
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between gap-1.5 px-3 py-[7px] min-h-11 rounded-[9px] border text-[13px] font-semibold transition-all hover:border-[var(--accent-border)] flex-1 sm:flex-none min-w-0 w-full sm:w-auto touch-manipulation"
        style={{ background: 'var(--panel-glass)', borderColor: 'rgba(148,163,184,.2)', color: 'var(--text-primary)' }}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <ModelIcon id={current?.id ?? 'auto'} size={14} />
          {/* truncate вместо переноса — длинное имя модели ("GPT-4o mini") без max-width
              переносилось на 2-3 строки и ломало высоту пилюли. Пилюля теперь на мобильном
              стоит на своей отдельной строке тулбара (не делит ряд с кнопкой отправки),
              поэтому ширина здесь щедрее, чем раньше. */}
          <span className="truncate min-w-0 flex-1 sm:flex-none sm:max-w-[160px]">{current?.label ?? (model === 'llama-3.1-fast' ? 'Стандартный чат' : 'GhostLine')}</span>
          {/* Цена/статус — пилюля теперь на своей строке, места хватает и на мобильном,
              прятать больше незачем. */}
          {current && <span className="flex flex-shrink-0 whitespace-nowrap">{costLabel(current)}</span>}
        </span>
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" className="flex-shrink-0">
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
                left: rect.left, minWidth: '210px', maxWidth: 'calc(100vw - 24px)', maxHeight: rect.maxHeight, overflowY: 'auto',
                background: 'var(--panel-glass-sidebar)', border: '1px solid var(--panel-glass-border)', WebkitBackdropFilter: 'blur(14px)', backdropFilter: 'blur(14px)', touchAction: 'pan-y', overscrollBehavior: 'contain',
                ...(rect.direction === 'up' ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
              }}
            >
            {options.length === 0 && (
              <p className="px-4 py-3 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                Список моделей ещё не загрузился
              </p>
            )}
            {options.map((opt) => {
              const locked = !planAtLeast(userPlan, opt.minPlan) && opt.id !== 'auto';
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    if (locked) { onUpgradeRequired?.({ modelLabel: opt.label, minPlan: opt.minPlan }); setOpen(false); return; }
                    setModel(opt.id);
                    setOpen(false);
                  }}
                  className={cn(
                    'w-full text-left px-4 py-2.5 min-h-11 text-[12px] transition-colors flex items-center gap-2 justify-between hover:bg-[var(--accent-dim)] touch-manipulation',
                    model === opt.id ? 'text-accent' : ''
                  )}
                  style={model !== opt.id ? { color: 'var(--text-primary)' } : {}}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <ModelIcon id={opt.id} size={16} />
                    <span className="flex flex-col min-w-0 leading-tight">
                      <span className="truncate">{opt.label}</span>
                      {/* Подпись бренда под именем модели — так пользователь видит, что это
                          реально Anthropic/OpenAI/Google, а не наша обёртка (см. GPTunneL). */}
                      {opt.blurb && (
                        <span className="truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>{opt.blurb}</span>
                      )}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5 flex-shrink-0 ml-2">
                    {locked ? (
                      <span className="text-[10px] text-[rgba(123,92,240,0.7)]">{opt.minPlan}</span>
                    ) : costLabel(opt)}
                    {model === opt.id && (
                      <svg width="11" height="11" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                        <path d="M3.5 10.5l5 5L17 6"/>
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

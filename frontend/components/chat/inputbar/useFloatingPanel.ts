'use client';

import { useState, useRef, useCallback, useLayoutEffect, useEffect } from 'react';

export interface FloatingPanelRect {
  left: number;
  top: number;
  bottom: number;
  maxHeight: number;
  direction: 'up' | 'down';
}

// Общая механика выпадающих списков выбора модели (ModelPill/ModelSelect) — портал
// в document.body + позиционирование по rect триггера с учётом реально доступного
// места на экране. Раньше maxHeight был фиксирован (360px) независимо от того,
// сколько места есть до края экрана — на длинных списках (14 видео-моделей,
// 9+ чат-моделей) панель вылезала за viewport, и часть пунктов (порой вместе с
// рамкой) была физически недостижима никаким скроллом (overflow-y:auto скроллит
// содержимое СВОЕЙ коробки, а не то, что видно на экране — если сама коробка
// вылезает за границу viewport, эта её часть не появится ни при каком скролле).
// Теперь считаем место в обе стороны от триггера и открываем туда, где его больше
// (не только когда предпочтительная сторона совсем впритык — триггеры внизу
// композера часто имеют "прилично, но недостаточно" места вниз и в разы больше вверх).
export function useFloatingPanel(open: boolean, preferredDirection: 'up' | 'down') {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<FloatingPanelRect | null>(null);

  const updateRect = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // На iOS position:fixed считается от layout viewport, а rect — от видимого.
    // Без сдвига на offsetTop список моделей открывается мимо пальца.
    const vv = window.visualViewport;
    const offsetTop = vv?.offsetTop ?? 0;
    const offsetLeft = vv?.offsetLeft ?? 0;
    const viewHeight = vv?.height ?? window.innerHeight;
    const viewWidth = vv?.width ?? window.innerWidth;
    const margin = 12;
    // На телефоне нижнее меню лежит в видимой области. Без этого запаса
    // список, открытый вниз, уходит под вкладки.
    const phoneNav = window.matchMedia('(max-width: 1023px)').matches ? 72 : 0;
    const spaceAbove = r.top - margin;
    const spaceBelow = viewHeight - r.bottom - margin - phoneNav;
    const preferred = preferredDirection === 'up' ? spaceAbove : spaceBelow;
    const other = preferredDirection === 'up' ? spaceBelow : spaceAbove;
    const phone = window.matchMedia('(max-width: 1023px)').matches;
    // На телефоне список над полем ввода. Вниз он упирается в нижнее меню
    // и показывает две строки, хотя над кнопкой есть место.
    let direction = other > preferred ? (preferredDirection === 'up' ? 'down' : 'up') : preferredDirection;
    if (phone && spaceAbove >= 200) direction = 'up';
    const available = direction === 'up' ? spaceAbove : spaceBelow;
    const maxHeight = Math.min(360, Math.max(80, available));
    const rawLeft = r.left + offsetLeft;
    const maxLeft = offsetLeft + viewWidth - margin - 180;
    setRect({
      left: Math.min(Math.max(offsetLeft + margin, rawLeft), Math.max(offsetLeft + margin, maxLeft)),
      top: r.top + offsetTop,
      bottom: r.bottom + offsetTop,
      maxHeight,
      direction,
    });
  }, [preferredDirection]);

  useLayoutEffect(() => {
    if (open) updateRect();
  }, [open, updateRect]);

  useEffect(() => {
    if (!open) return;
    function onScrollOrResize() { updateRect(); }
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    window.visualViewport?.addEventListener('resize', onScrollOrResize);
    window.visualViewport?.addEventListener('scroll', onScrollOrResize);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.visualViewport?.removeEventListener('resize', onScrollOrResize);
      window.visualViewport?.removeEventListener('scroll', onScrollOrResize);
    };
  }, [open, updateRect]);

  return { triggerRef, panelRef, rect };
}

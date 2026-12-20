/**
 * The window-wide tooltip layer that replaces native title tooltips.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */
import { useEffect, useState } from 'react';
import { FONT, LINE, RADIUS, SURFACE, TEXT } from '../ui-tokens';

/**
 * One tooltip for the whole window, drawn by us. Native `title` tooltips are
 * painted by Chromium only while the window is the key window, and a
 * frameless popup that the pointer merely crosses usually is not — measured
 * in the first live test as "the tooltip almost never shows". Elements carry
 * `data-tip` instead; this layer reads it on hover and positions a box under
 * the element, clamped to the viewport.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const onOver = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
      const text = el?.getAttribute('data-tip');
      if (!el || !text) {
        setTip(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setTip({ text, x: r.left, y: r.bottom + 6 });
    };
    const onLeave = () => setTip(null);
    document.addEventListener('mouseover', onOver);
    document.addEventListener('mousedown', onLeave);
    document.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onLeave);
    return () => {
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mousedown', onLeave);
      document.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onLeave);
    };
  }, []);
  if (!tip) return null;
  const maxWidth = 360;
  const left = Math.max(8, Math.min(tip.x, window.innerWidth - maxWidth - 8));
  return (
    <div
      role="tooltip"
      style={{
        position: 'fixed',
        left,
        top: Math.min(tip.y, window.innerHeight - 60),
        maxWidth,
        padding: '5px 8px',
        backgroundColor: SURFACE.hover,
        color: TEXT.primary,
        border: `1px solid ${LINE.strong}`,
        borderRadius: RADIUS.control,
        fontSize: FONT.sm,
        lineHeight: '15px',
        whiteSpace: 'pre-wrap',
        pointerEvents: 'none',
        zIndex: 10000,
        boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
      }}
    >
      {tip.text}
    </div>
  );
}

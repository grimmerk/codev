/**
 * The thin row above the Sessions list (Settings → Sessions → The room): the
 * same animals as in the room, on a shelf. It shows what the list cannot: who
 * asks something in plain text. Design: docs/session-room-design.md § 6.
 */
import { FC, MouseEvent, useEffect, useRef, useState } from 'react';

import { ACCENT, FONT, STATE, TEXT } from '../ui-tokens';
import { headline } from './room-facts';
import { lookOf, RoomPerson } from './room-people';
import { Card, useSize } from './SessionRoom';
import { paintRow, planRow, ROW_ART_H } from './row-scene';
import { useCast } from './use-cast';
import { useAttention, useMinute, useRoomFilm } from './use-room-film';

export interface RoomRowProps {
  people: RoomPerson[];
  /** The conversation (⌘O) lies over it. */
  covered: boolean;
  /** The session of the highlighted row of the list. */
  selectedKey: string | null;
  /** Every account was asked who waits, after the last one stopped. */
  looked: boolean;
  /** Why that is not known. */
  trouble: string | null;
  /** Set while "Reply to several" is on: who was chosen. */
  chosen?: (p: RoomPerson) => boolean;
  onOpen: (e: MouseEvent, p: RoomPerson) => void;
  onMenu: (e: MouseEvent, p: RoomPerson) => void;
  onMinute: () => void;
}

/** What the line at the right end needs. */
const LINE_W = 170;

export const RoomRow: FC<RoomRowProps> = ({ people, covered, selectedKey, looked, trouble, chosen, onOpen, onMenu, onMinute }) => {
  const { ref, size } = useSize();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const attention = useAttention();
  const seen = attention.seen && !covered;
  const front = attention.front && !covered;
  const minute = useMinute(seen);
  const firstMinute = useRef(minute);
  useEffect(() => {
    if (minute !== firstMinute.current) onMinute();
  }, [minute]);
  const [hovered, setHovered] = useState<string | null>(null);
  const { looks, seated } = useCast(people);
  const scale = Number.isInteger(1.5 * (window.devicePixelRatio || 1)) ? 1.5 : 1;
  const plan = planRow(seated.map((p) => p.key), size?.w ?? 800, scale);
  useRoomFilm(
    canvasRef,
    plan,
    size ? seated.map((p) => ({ key: p.key, pose: p.is.pose, look: lookOf(p, looks), ghost: p.ghost })) : [],
    { lampOn: new Set(people.filter((p) => p.is.pose === 'typing').map((p) => p.key)), days: {}, hatchClosed: false, quiet: false },
    minute,
    { front, seen },
    paintRow,
  );
  const wide = Math.min(28, plan.frontSlot / scale);
  const end = seated.length ? (plan.places[seated[seated.length - 1].key].x + 18) * scale : 0;
  const shown = seated.find((p) => p.key === hovered);
  return (
    <div ref={ref} data-room-row role="group" aria-label="Running sessions" style={{ position: 'relative', height: ROW_ART_H * scale, margin: '8px 0 0', flexShrink: 0, zIndex: 3 }}>
      <canvas ref={canvasRef} width={plan.w} height={plan.h} style={{ display: 'block', width: plan.w * scale, height: plan.h * scale, imageRendering: 'pixelated' }} />
      {seated.map((p) => {
        const x = plan.places[p.key].x * scale;
        return (
          <button
            key={p.key}
            type="button"
            tabIndex={-1}
            data-room-person={p.key}
            data-pose={p.is.pose}
            aria-label={[p.title, p.project, p.is.words, p.is.ask].filter(Boolean).join(', ')}
            onMouseDown={(e) => e.preventDefault()} // the search box keeps the keys
            onClick={(e) => onOpen(e, p)}
            onContextMenu={(e) => onMenu(e, p)}
            onMouseEnter={() => setHovered(p.key)}
            onMouseLeave={() => setHovered((h) => (h === p.key ? null : h))}
            style={{ position: 'absolute', left: x - (wide * scale) / 2, top: 0, width: wide * scale, height: ROW_ART_H * scale, background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
          >
            {p.is.pose === 'hand-up' && (
              <span aria-hidden style={{ position: 'absolute', left: 0, top: 3, width: 9, height: 11, lineHeight: '11px', background: STATE.attention.text, color: TEXT.onHighlight, fontSize: '9px', fontWeight: 700 }}>
                !
              </span>
            )}
            {chosen?.(p) && (
              <span aria-hidden data-room-chosen style={{ position: 'absolute', right: 0, top: 3, width: 11, height: 11, lineHeight: '11px', background: ACCENT.base, color: TEXT.onAccent, fontSize: '9px' }}>
                ✓
              </span>
            )}
            {p.key === selectedKey && <span aria-hidden style={{ position: 'absolute', left: 3, right: 3, bottom: 0, height: 2, background: ACCENT.base }} />}
          </button>
        );
      })}
      {size && size.w - end > LINE_W && people.length > 0 && (
        <div data-room-headline data-tip={trouble ?? undefined} style={{ position: 'absolute', right: 12, top: 0, maxWidth: size.w - end - 24, lineHeight: `${23 * scale}px`, fontSize: FONT.sm, color: trouble ? STATE.warn.text : TEXT.secondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {trouble ? 'could not look who asks' : headline(people.map((p) => p.is), looked).split(' · ').slice(0, 2).join(' · ')}
        </div>
      )}
      {shown && <Card p={shown} at={plan.places[shown.key]} plan={plan} viewTop={0} />}
    </div>
  );
};

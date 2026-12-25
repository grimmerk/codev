/**
 * The room: the running sessions as animals in a workshop, in place of the
 * list. The picture is a canvas (use-room-film.ts); everything that is read or
 * clicked is ordinary HTML above it. Design: docs/session-room-design.md.
 */
import { CSSProperties, FC, MouseEvent, ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { ACCENT, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { CLOTHS, LOOKS_KEY, LooksStore, readLooks, withLooks } from './looks';
import { allQuiet, bubbleText, headline, standOf } from './room-facts';
import { BUBBLE_CSS, layoutRoom, Place, RoomPlan, SCALES } from './room-layout';
import { chairOrder, daysOf, lookOf, RoomPerson } from './room-people';
import { TABLE_FRONT, TABLE_TOP } from './scene';
import { useAttention, useMinute, useRoomFilm } from './use-room-film';

export interface SessionRoomProps {
  /** Everybody, also those a search does not match. */
  people: RoomPerson[];
  /** The place of a person in the rows ↑ ↓ go through; -1 while a search leaves it out. */
  indexOf: (p: RoomPerson) => number;
  /** The one ↩ opens: marked. */
  selectedKey: string | null;
  /** Chosen with the keys: its card stays. One the pointer crossed keeps only the mark. */
  pickedKey: string | null;
  /** 0 until it was found out who asks something. */
  lookedAt: number;
  error: string | null;
  warnings: string[];
  onHover: (e: MouseEvent, index: number) => void;
  onOpen: (e: MouseEvent, p: RoomPerson, index: number) => void;
  onMenu: (e: MouseEvent, p: RoomPerson) => void;
  onLeave: () => void;
  /** Once a minute while the window is on screen: who still runs? Nothing tells CodeV that a session was killed. */
  onMinute: () => void;
  /** Set while "Reply to several" is on: who was chosen. */
  chosen?: (p: RoomPerson) => boolean;
  /** The reply box or the details of the selected session, on the user's desk. */
  children?: ReactNode;
}

/** Colours of things in the picture, for the words on them. */
const PAPER = '#efe6d3';
const INK = '#2b2320';

const storedLooks = (): LooksStore => {
  try {
    return readLooks(window.localStorage.getItem(LOOKS_KEY));
  } catch {
    return readLooks(null);
  }
};
const storeLooks = (v: LooksStore): void => {
  try {
    window.localStorage.setItem(LOOKS_KEY, JSON.stringify(v));
  } catch {
    // Then the animals are dealt again next time.
  }
};

const useSize = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => setSize((s) => (s && s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, size };
};

/** What the sign on the closed hatch says: when the first limit ends; `…` when others end later. */
const backAt = (people: readonly RoomPerson[], now: number): string => {
  const times = [...new Set(people.filter((p) => p.is.pose === 'stopped').map((p) => p.is.until ?? 0))].sort((a, b) => a - b);
  if (!times.length) return '';
  const known = times.filter((t) => t > 0);
  if (!known.length) return 'closed';
  const at = new Date(known[0]);
  // Short: it hangs on a small shutter. A limit is a week away at most, so the weekday is enough.
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = at.toDateString() === new Date(now).toDateString() ? '' : `${at.toLocaleDateString('en-GB', { weekday: 'short' })} `;
  return `${day}${time}${times.length > 1 ? ' …' : ''}`;
};

/** How far above its place the top of an animal's head is, as its pose has it. */
const headOf = (p: RoomPerson): number => (p.is.pose === 'asleep' ? 16 : standOf(p.is.pose) === 'seat' ? 25 : 28);

/** Where an animal is on screen: what is hovered and clicked. */
const boxOf = (p: RoomPerson, at: Place, plan: RoomPlan): CSSProperties => {
  const stand = standOf(p.is.pose);
  const [x, y, w, h] =
    stand === 'front' ? [at.x - 11, at.y - 27, 25, plan.desk.y - at.y + 27] : stand === 'hatch' ? [at.x - 9, at.y - 26, 18, 26] : [at.x - 14, at.y - 21, 28, 27];
  const k = plan.scale;
  return { position: 'absolute', left: x * k, top: y * k, width: w * k, height: h * k };
};

const Bubble: FC<{ text: string; width: number; at: Place; plan: RoomPlan }> = ({ text, width, at, plan }) => {
  const k = plan.scale;
  const small = width < 84;
  const left = Math.max(2, Math.min(at.x * k - width / 2, plan.w * k - width - 2));
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        left: small ? at.x * k - 11 : left,
        bottom: (plan.h - at.y + 28) * k,
        width: small ? 22 : width,
        maxHeight: BUBBLE_CSS - 8,
        boxSizing: 'border-box',
        padding: small ? '0 0 2px' : '3px 7px 4px',
        textAlign: small ? 'center' : 'left',
        background: PAPER,
        color: INK,
        // Corners of one step, as everything here has.
        boxShadow: `0 -2px 0 ${PAPER}, 0 2px 0 ${PAPER}, -2px 0 0 ${PAPER}, 2px 0 0 ${PAPER}, 0 4px 0 rgba(20, 14, 10, 0.35)`,
        fontSize: FONT.sm,
        lineHeight: '14px',
        pointerEvents: 'none',
      }}
    >
      <div style={small ? undefined : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{small ? '?' : text}</div>
      <span style={{ position: 'absolute', left: small ? 8 : Math.max(8, Math.min(at.x * k - left - 3, width - 14)), bottom: -6, width: 6, height: 4, background: PAPER }} />
    </div>
  );
};

const CARD_W = 270;
const Card: FC<{ p: RoomPerson; at: Place; plan: RoomPlan; viewTop: number }> = ({ p, at, plan, viewTop }) => {
  const k = plan.scale;
  const left = Math.max(6, Math.min(at.x * k - CARD_W / 2, plan.w * k - CARD_W - 6));
  const head = (at.y - 29) * k;
  // Above the head, or below the table when the card would leave the picture.
  const above = head - viewTop > 118;
  return (
    <div
      data-room-card
      style={{
        position: 'absolute',
        left,
        width: CARD_W,
        boxSizing: 'border-box',
        ...(above ? { bottom: plan.h * k - head } : { top: (at.y + TABLE_TOP + TABLE_FRONT + 3) * k }),
        padding: '7px 10px 8px',
        background: SURFACE.panel,
        border: `1px solid ${LINE.strong}`,
        borderRadius: RADIUS.control,
        boxShadow: '0 4px 14px rgba(0, 0, 0, 0.55)',
        fontSize: FONT.sm,
        lineHeight: '15px',
        color: TEXT.secondary,
        pointerEvents: 'none',
        zIndex: 5,
      }}
    >
      <div style={{ color: TEXT.primary, fontSize: FONT.md, fontWeight: 600, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' }}>{p.title}</div>
      <div>{[p.project, p.account, daysOf(p) > 0 ? `up ${daysOf(p)} day${daysOf(p) === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</div>
      <div style={{ color: p.is.pose === 'hand-up' ? STATE.attention.text : p.is.pose === 'typing' ? STATE.working.text : TEXT.body }}>{p.is.words}</div>
      {p.is.ask && <div style={{ color: TEXT.body, marginTop: 3, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' }}>{p.is.ask}</div>}
    </div>
  );
};

const Header: FC<Pick<SessionRoomProps, 'people' | 'lookedAt' | 'error' | 'warnings' | 'onLeave'> & { looks: LooksStore; width: number }> = ({ people, lookedAt, error, warnings, onLeave, looks, width }) => {
  const accounts = [...new Set(people.map((p) => p.account).filter(Boolean))];
  const trouble = error ? `could not look who asks: ${error}` : warnings.length ? `not every account answered: ${warnings[0]}` : '';
  return (
    <div style={{ display: 'flex', gap: '10px', alignItems: 'baseline', padding: '6px 10px', fontSize: FONT.sm, color: TEXT.secondary, borderBottom: `1px solid ${LINE.default}`, whiteSpace: 'nowrap' }}>
      <span style={{ color: TEXT.primary, fontWeight: 600 }}>The room</span>
      <span data-room-headline style={{ overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: width < 560 ? 1 : 0 }}>
        {people.length ? [headline(people.map((p) => p.is), lookedAt > 0 && !error && !warnings.length), !lookedAt && !error && 'looking who asks…'].filter(Boolean).join(' · ') : 'no session is running'}
      </span>
      {trouble && (
        <span data-tip={[error, ...warnings].filter(Boolean).join('\n')} style={{ color: STATE.warn.text, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {trouble}
        </span>
      )}
      <span style={{ marginLeft: 'auto', display: 'flex', gap: '10px', alignItems: 'baseline', overflow: 'hidden' }}>
        {accounts.length > 1 && width >= 560 &&
          accounts.map((a) => (
            <span key={a} data-tip={`Sessions of ${a} wear this colour`}>
              <span style={{ display: 'inline-block', width: 8, height: 8, marginRight: 4, background: CLOTHS[looks.accounts[a] ?? 0] }} />
              {a}
            </span>
          ))}
        {width >= 920 && <span style={{ color: HINT_TEXT_COLOR }}>↑↓ ↩ opens, r answers</span>}
      </span>
      <button
          type="button"
          tabIndex={-1}
          aria-label="Leave the room"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onLeave}
          style={{ background: 'none', border: 'none', padding: 0, color: HINT_TEXT_COLOR, fontSize: FONT.sm, cursor: 'pointer', flexShrink: 0 }}
        >
          ✕
        </button>
    </div>
  );
};

export const SessionRoom: FC<SessionRoomProps> = (props) => {
  const { people, indexOf, selectedKey, pickedKey, lookedAt, error, warnings, onHover, onOpen, onMenu, onMinute, chosen, children } = props;
  const { ref, size } = useSize();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { front, seen } = useAttention();
  const minute = useMinute(seen);
  const [hovered, setHovered] = useState<string | null>(null);
  const firstMinute = useRef(minute);
  useEffect(() => {
    if (minute !== firstMinute.current) onMinute();
  }, [minute]);
  // The keys chose: a pointer that still rests on an animal does not speak any more.
  useEffect(() => {
    if (pickedKey) setHovered(null);
  }, [pickedKey]);

  // Who is which animal, and who sits where: worked out from the last commit's
  // answer in every render, and kept once this render is on screen.
  const looksRef = useRef<LooksStore | null>(null);
  looksRef.current ??= storedLooks();
  const looks = withLooks(looksRef.current, people.map((p) => p.row.sessionId), people.map((p) => p.account).filter(Boolean));
  const chairsRef = useRef<string[]>([]);
  const chairs = chairOrder(chairsRef.current, people);
  useLayoutEffect(() => {
    chairsRef.current = chairs;
    if (looks === looksRef.current) return;
    looksRef.current = looks;
    storeLooks(looks);
  });

  const byKey = new Map(people.map((p) => [p.key, p]));
  const seated = chairs.map((k) => byKey.get(k) as RoomPerson);
  // Whole device pixels only, or some art pixels would be wider than others.
  const dpr = window.devicePixelRatio || 1;
  const scales = SCALES.filter((s) => Number.isInteger(s * dpr));
  // At the desk and at the hatch: who came first stands first.
  const forLayout = seated.map((p) => ({ key: p.key, project: p.project, stand: standOf(p.is.pose), rank: standOf(p.is.pose) === 'seat' ? 0 : p.is.since }));
  const layoutKey = JSON.stringify([size, dpr, forLayout]);
  const planRef = useRef<{ key: string; plan: RoomPlan } | null>(null);
  if (planRef.current?.key !== layoutKey) {
    planRef.current = { key: layoutKey, plan: layoutRoom(forLayout, size?.w ?? 800, size?.h ?? 480, scales.length ? scales : [2, 1]) };
  }
  const { plan } = planRef.current;
  const k = plan.scale;

  useRoomFilm(
    canvasRef,
    plan,
    size ? seated.map((p) => ({ key: p.key, pose: p.is.pose, look: lookOf(p, looks), ghost: p.ghost, dim: indexOf(p) < 0 })) : [],
    {
      lampOn: new Set(people.filter((p) => p.is.pose === 'typing').map((p) => p.key)),
      // As far as the plant can grow: another day alone is no new picture.
      days: Object.fromEntries(people.filter((p) => daysOf(p) > 0).map((p) => [p.key, daysOf(p) >= 7 ? 7 : daysOf(p) >= 3 ? 3 : 1])),
      hatchClosed: people.some((p) => p.is.pose === 'stopped'),
      // Only when it was found out: the cat says that nobody asks.
      quiet: allQuiet(people.map((p) => p.is), lookedAt > 0 && !error && !warnings.length),
    },
    minute,
    front,
  );

  const shown = byKey.get(hovered ?? '') ?? byKey.get(pickedKey ?? '');
  // The mark is on the one ↩ opens, whatever the pointer is on.
  const marked = byKey.get(selectedKey ?? '');
  const pointer = (p: RoomPerson) => ({
    onMouseDown: (e: MouseEvent) => e.preventDefault(), // the search box keeps the keys
    onClick: (e: MouseEvent) => onOpen(e, p, indexOf(p)),
    onContextMenu: (e: MouseEvent) => onMenu(e, p),
    onMouseEnter: () => setHovered(p.key),
    onMouseMove: (e: MouseEvent) => {
      if (e.movementX || e.movementY) setHovered(p.key);
      if (indexOf(p) >= 0) onHover(e, indexOf(p));
    },
    onMouseLeave: () => setHovered((h) => (h === p.key ? null : h)),
  });
  const closed = backAt(people, minute * 60_000);
  return (
    <div data-session-room style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <Header {...props} looks={looks} width={size?.w ?? 800} />
      <div ref={ref} style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', background: '#17110f' }}>
        <div role="group" aria-label="Running sessions" style={{ position: 'relative', width: plan.w * k, height: plan.h * k, margin: '0 auto', overflow: 'hidden' }}>
          <canvas ref={canvasRef} width={plan.w} height={plan.h} style={{ display: 'block', width: plan.w * k, height: plan.h * k, imageRendering: 'pixelated' }} />
          {plan.tables.map((t) => (
            <div
              key={`${t.project} ${t.keys[0]}`}
              data-room-table={t.project}
              style={{
                position: 'absolute',
                left: (t.x + 4) * k,
                top: (t.y + TABLE_TOP + 1) * k,
                width: (t.w - 8) * k,
                height: (TABLE_FRONT - 2) * k,
                lineHeight: `${(TABLE_FRONT - 2) * k}px`,
                textAlign: 'center',
                color: '#e6d3ab',
                fontSize: k < 2 ? '9px' : k < 3.5 ? FONT.sm : FONT.lg,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
              }}
            >
              {t.project}
            </div>
          ))}
          {closed && (
            <div
              data-room-sign
              style={{
                position: 'absolute',
                left: (plan.hatch.x + plan.hatch.w / 2) * k,
                top: (plan.hatch.y + 8) * k,
                transform: 'translateX(-50%)',
                padding: '1px 5px 2px',
                background: PAPER,
                color: INK,
                fontSize: k < 2 ? '9px' : k < 3.5 ? FONT.xs : FONT.md,
                lineHeight: '14px',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
              }}
            >
              {closed}
            </div>
          )}
          {people
            .filter((p) => p.is.pose === 'hand-up' && p !== shown && indexOf(p) >= 0)
            .map((p) => (
              <Bubble key={p.key} text={bubbleText(p.is.ask ?? '')} width={Math.min(200, Math.floor(plan.frontSlot) - 10)} at={plan.places[p.key]} plan={plan} />
            ))}
          {[...people]
            .sort((a, b) => plan.places[a.key].y - plan.places[b.key].y)
            .map((p) => (
              <button
                key={p.key}
                type="button"
                tabIndex={-1}
                data-room-person={p.key}
                data-pose={p.is.pose}
                {...(indexOf(p) >= 0 ? { 'data-session-index': indexOf(p) } : {})}
                aria-label={[p.title, p.project, p.is.words, p.is.ask].filter(Boolean).join(', ')}
                {...pointer(p)}
                style={{ ...boxOf(p, plan.places[p.key], plan), background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
              />
            ))}
          {chosen &&
            people.filter(chosen).map((p) => (
              <span
                key={p.key}
                data-room-chosen
                style={{ position: 'absolute', left: (plan.places[p.key].x - 9) * k - 6, top: (plan.places[p.key].y - headOf(p) + 6) * k, width: 14, height: 14, lineHeight: '14px', textAlign: 'center', background: ACCENT.base, color: TEXT.onAccent, fontSize: FONT.xs, pointerEvents: 'none' }}
              >
                ✓
              </span>
            ))}
          {marked && (
              <span
                style={{
                  position: 'absolute',
                  left: plan.places[marked.key].x * k - 5,
                  top: (plan.places[marked.key].y - headOf(marked)) * k,
                  borderLeft: '5px solid transparent',
                  borderRight: '5px solid transparent',
                  borderTop: `6px solid ${ACCENT.base}`,
                  pointerEvents: 'none',
                  zIndex: 6,
                }}
              />
          )}
          {shown && <Card p={shown} at={plan.places[shown.key]} plan={plan} viewTop={ref.current?.scrollTop ?? 0} />}
          {!people.length && <div style={{ position: 'absolute', left: 0, right: 0, top: '46%', textAlign: 'center', color: '#e6d3ab', fontSize: FONT.md }}>Everybody has gone home</div>}
        </div>
      </div>
      {children && <div style={{ position: 'absolute', left: 0, right: 0, bottom: 8, zIndex: 7 }}>{children}</div>}
    </div>
  );
};

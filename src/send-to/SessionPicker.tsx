/** Which session gets the selected text (send-to.ts). A dialog: it owns the keys while it is open. */
import { FC, useEffect, useMemo, useRef, useState } from 'react';

import { isImeKey } from '../reply-sender';
import { formatRelativeTime } from '../switcher/format';
import { chipStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { accountNote, offered, SendToSource, SendToTarget } from './send-to';

export const SessionPicker: FC<{
  source: SendToSource;
  text: string;
  targets: readonly SendToTarget[];
  recent: readonly string[];
  showAccounts: boolean;
  onChoose: (target: SendToTarget) => void;
  onClose: () => void;
}> = ({ source, text, targets, recent, showAccounts, onChoose, onClose }) => {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => offered(targets, query, recent, source.sessionId), [targets, query, recent, source.sessionId]);
  const titles = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of targets) count.set(t.title, (count.get(t.title) ?? 0) + 1);
    return count;
  }, [targets]);
  const index = Math.min(at, shown.length - 1);
  const picked = shown[index];
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  const note = picked && accountNote(source.accountLabel, picked.accountLabel);

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.45)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '9vh' }}
    >
      <div
        data-settings-panel
        data-session-picker
        role="dialog"
        aria-modal
        aria-label="Send the selected text to a session"
        // The keys stay in the search field, wherever one clicks.
        onMouseDown={(e) => {
          if (e.target !== inputRef.current) e.preventDefault();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          // Escape and Enter of an input method are its own.
          if (isImeKey({ ...e, isComposing: e.nativeEvent.isComposing, key: e.key, keyCode: e.keyCode })) return;
          if (e.key === 'Escape') onClose();
          else if (e.key === 'ArrowDown') setAt(Math.min(index + 1, shown.length - 1));
          else if (e.key === 'ArrowUp') setAt(Math.max(index - 1, 0));
          else if (e.key === 'Enter') picked && onChoose(picked);
          else if (e.key !== 'Tab') return;
          e.preventDefault();
        }}
        style={{ width: 'min(560px, 92vw)', maxHeight: '78vh', display: 'flex', flexDirection: 'column', background: SURFACE.raised, border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.panel, color: TEXT.primary, boxShadow: '0 8px 30px rgba(0,0,0,0.6)' }}
      >
        <div style={{ padding: '10px 12px 6px' }}>
          <div title={text} style={{ fontSize: FONT.sm, color: TEXT.secondary, marginBottom: '6px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            “{text}”
          </div>
          <input
            ref={inputRef}
            value={query}
            placeholder="To which session? Title, folder or account"
            aria-label="Search sessions"
            onChange={(e) => {
              setQuery(e.target.value);
              setAt(0);
            }}
            style={{ width: '100%', boxSizing: 'border-box', background: SURFACE.field, border: `1px solid ${LINE.default}`, borderRadius: RADIUS.control, color: TEXT.primary, padding: '6px 8px', fontSize: FONT.md, outline: 'none' }}
          />
        </div>
        <div ref={listRef} role="listbox" aria-label="Sessions" style={{ overflowY: 'auto', minHeight: 0 }}>
          {shown.map((t, i) => (
            <div
              key={`${t.accountLabel ?? ''}/${t.sessionId}`}
              role="option"
              aria-selected={i === index}
              onMouseMove={() => setAt(i)}
              onClick={() => onChoose(t)}
              style={{ display: 'flex', alignItems: 'center', gap: '7px', padding: '5px 12px', cursor: 'pointer', fontSize: FONT.md, background: i === index ? SURFACE.cursor : 'transparent' }}
            >
              <span title={t.running ? 'Running' : 'Not running'} style={{ width: '8px', flexShrink: 0, color: t.running ? STATE.live.text : HINT_TEXT_COLOR }}>{t.running ? '●' : '○'}</span>
              <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.title}</span>
              {/* `/branch` copies share a title. */}
              {titles.get(t.title)! > 1 && <span style={{ flexShrink: 0, fontSize: FONT.sm, color: TEXT.secondary }}>{t.sessionId.slice(0, 8)}</span>}
              <span style={{ flexShrink: 1, minWidth: 0, maxWidth: '30%', fontSize: FONT.sm, color: TEXT.secondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.project.split('/').pop()}</span>
              {showAccounts && t.accountLabel && <span style={{ ...chipStyle('lineage'), flexShrink: 0 }}>{t.accountLabel}</span>}
              <span style={{ width: '58px', flexShrink: 0, textAlign: 'right', fontSize: FONT.xs, color: TEXT.secondary }}>{formatRelativeTime(t.lastTimestamp)}</span>
            </div>
          ))}
          {!shown.length && <div style={{ padding: '14px 12px', fontSize: FONT.md, color: TEXT.secondary }}>No session that CodeV lists has these words in its title, folder or account.</div>}
        </div>
        <div style={{ padding: '6px 12px 8px', borderTop: `1px solid ${LINE.default}`, fontSize: FONT.sm, color: note ? STATE.warn.text : TEXT.secondary }}>
          {note ? `Another account: “${source.accountLabel}” → “${picked.accountLabel}”` : '↩ puts it into that session’s reply and goes there · nothing is sent · Esc'}
        </div>
      </div>
    </div>
  );
};

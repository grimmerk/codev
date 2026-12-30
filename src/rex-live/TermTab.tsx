/**
 * The Term tab: CodeV's own shell and, with the setting on, a bar to choose
 * a pane of Rex instead. The shell stays mounted behind it, as it did behind
 * the other tabs.
 */
import { FC, useCallback, useEffect, useState } from 'react';

import TerminalTab from '../terminal-tab';
import { FONT, LINE, RADIUS, SURFACE, TEXT } from '../ui-tokens';
import type { ListedPane, PaneSession, PanesAnswer } from './live-service';
import { RexTerminal } from './RexTerminal';
import type { RexLive } from './use-rex-live';

const SHELL = 'codev';
/** The pane that is shown, when it is not in the list: chosen from a row, or gone. */
const SHOWN = 'shown';

/** `fix login · api tests › tab 2 (claude · acme-shop)`. */
export const paneLabel = (p: Pick<ListedPane, 'name' | 'about' | 'claude'>): string =>
  p.claude ? `${p.claude.title} · ${p.name}` : p.about ? `${p.name} (${p.about})` : p.name;

const Chooser: FC<{
  live: RexLive;
  visible: boolean;
  is: { name: string; claude: PaneSession | null } | null;
  /** The place beside the list, for the line of the pane that is shown. */
  slotRef: (place: HTMLElement | null) => void;
}> = ({ live, visible, is, slotRef }) => {
  const [answer, setAnswer] = useState<PanesAnswer | null>(null);
  const read = useCallback(() => {
    window.electronAPI
      .rexLivePanes()
      .then(setAnswer)
      .catch(() => setAnswer({ ok: false, message: 'CodeV could not ask Rex' }));
  }, []);
  // When the tab or the window is come to. Not when the list is opened: it must not change under the pointer.
  useEffect(() => {
    if (!visible) return undefined;
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [visible, read]);
  const panes = answer?.ok ? answer.panes : [];
  const { source } = live;
  const chosen = source && 'address' in source.target ? source.target.address.block : null;
  const inList = chosen && panes.some((p) => p.block === chosen);
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '4px 8px',
        fontSize: FONT.sm,
        color: TEXT.hint,
        backgroundColor: SURFACE.panel,
        borderBottom: `1px solid ${LINE.subtle}`,
      }}
    >
      <select
        aria-label="What the Term tab shows"
        data-rex-chooser
        value={!source ? SHELL : inList ? chosen : SHOWN}
        onChange={(e) => {
          const pane = panes.find((p) => p.block === e.target.value);
          if (pane) {
            const { endpoint, session, block } = pane;
            live.show({ target: { address: { endpoint, session, block } }, label: paneLabel(pane) });
          } else if (e.target.value === SHELL) live.showShell();
        }}
        style={{
          maxWidth: '45%',
          padding: '2px 4px',
          fontSize: FONT.sm,
          color: TEXT.primary,
          backgroundColor: SURFACE.field,
          border: `1px solid ${LINE.default}`,
          borderRadius: RADIUS.control,
          outline: 'none',
        }}
      >
        <option value={SHELL}>CodeV’s own shell</option>
        {source && !inList && <option value={SHOWN}>{is ? paneLabel({ ...is, about: '', claude: is.claude ?? undefined }) : source.label}</option>}
        {panes.length > 0 && (
          <optgroup label="In Rex">
            {panes.map((p) => (
              <option key={p.block} value={p.block}>
                {paneLabel(p)}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {source ? (
        <div ref={slotRef} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px', color: TEXT.secondary }} />
      ) : (
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-rex-note>
          {answer && !answer.ok
            ? `Rex: ${'message' in answer ? answer.message : ''}`
            : 'Sessions in Ghostty, iTerm2 and other terminals cannot be shown here, only those in Rex.'}
        </span>
      )}
    </div>
  );
};

export const TermTab: FC<{ visible: boolean; live: RexLive; onLaunchExternal: () => void }> = ({ visible, live, onLaunchExternal }) => {
  const [is, setIs] = useState<{ name: string; claude: PaneSession | null } | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const { source } = live;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%' }}>
      {live.on && <Chooser live={live} visible={visible} is={is} slotRef={setSlot} />}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <div style={{ position: 'absolute', inset: 0, visibility: source ? 'hidden' : 'inherit' }}>
          <TerminalTab visible={visible && !source} onLaunchExternal={onLaunchExternal} />
        </div>
        {source && (
          <div style={{ position: 'absolute', inset: 0 }}>
            <RexTerminal key={JSON.stringify(source.target)} target={source.target} visible={visible} slot={slot} onIs={setIs} />
          </div>
        )}
      </div>
    </div>
  );
};

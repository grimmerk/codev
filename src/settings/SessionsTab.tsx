/**
 * Settings → Sessions: what the rows show, the status hook, the notch pill,
 * the transcript archive, the memory warning and the auto-backup.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { BACKUP_SETTING_EVENT } from '../before-restart/use-before-restart';
import { SessionPanelSetting } from '../session-panel/SessionPanelSetting';
import { UserPromptPreview } from '../session-preview';
import { hookHealthView } from '../status-hook-health-view';
import { ROW_DENSITY_EVENT, ROW_DENSITY_KEY, RowDensity } from '../row-density';
import {
  SESSIONS_OPEN_SCOPE_EVENT,
  SESSIONS_OPEN_SCOPE_KEY,
  SessionsOpenScope,
} from '../sessions-open-scope';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, TEXT } from '../ui-tokens';
import { CodexSessionsSetting } from './CodexSessionsSetting';
import { AwaySetting } from '../away-view/AwaySetting';
import { PullStateSetting } from '../pull-state/PullStateSetting';
import { RexLiveSetting } from '../rex-live/RexLiveSetting';
import { RoomSetting } from '../session-room/RoomSetting';
import { WaitingSetting } from '../waiting-view/WaitingSetting';
import { OpenQuestionsSetting } from '../open-questions/OpenQuestionsSetting';
import {
  labelStyle,
  rowStyle,
  selectStyle,
  smallButtonStyle,
  THEME,
} from './styles';
import type { useSessionSettings } from './use-session-settings';

type Props = ReturnType<typeof useSessionSettings> & {
  saveCallback: ((key: string, value: string | boolean) => void) | undefined;
};

export const SessionsTab = ({
  saveCallback,
  sessionPreview,
  setSessionPreview,
  rowDensity,
  setRowDensitySetting,
  openScope,
  setOpenScopeSetting,
  sessionStatusHooks,
  setSessionStatusHooks,
  hookHealth,
  hookHealthBusy,
  hookHealthNote,
  setHookHealthNote,
  refreshHookHealth,
  reinstallHook,
  notchPill,
  setNotchPill,
  pillPermission,
  setPillPermission,
  pillPermissionError,
  setPillPermissionError,
  autoBackup,
  setAutoBackup,
  memoryWarning,
  setMemoryWarning,
  transcriptArchive,
  setTranscriptArchive,
}: Props) => {
  return (
    <div style={{ padding: '4px 0' }}>
      <div style={rowStyle}>
        <span
          style={labelStyle}
          title="Compact: one line per row; the preview lines below open on the row you select with the keyboard, on a session waiting for you, and on every row while searching. Comfortable: every row shows them."
        >
          Rows
        </span>
        <select
          value={rowDensity}
          onChange={(e) => {
            const value: RowDensity = e.target.value === 'comfortable' ? 'comfortable' : 'compact';
            setRowDensitySetting(value);
            try {
              localStorage.setItem(ROW_DENSITY_KEY, value);
            } catch {
              // Best effort, like the switcher's own chips.
            }
            window.dispatchEvent(new CustomEvent(ROW_DENSITY_EVENT, { detail: value }));
          }}
          style={selectStyle}
        >
          <option value="compact">Compact — preview on the selected row</option>
          <option value="comfortable">Comfortable — preview on every row</option>
        </select>
      </div>
      <div style={rowStyle}>
        <span
          style={labelStyle}
          title="Running only: each time the window opens on Sessions, or you switch to the Sessions tab, the list starts in the live scope (the same as the ● live chip or is:live). The chip still shows every session until the next open. A saved list you are viewing stays as it is."
        >
          When the window opens, show
        </span>
        <select
          aria-label="When the window opens, show"
          value={openScope}
          onChange={(e) => {
            const value: SessionsOpenScope = e.target.value === 'live' ? 'live' : 'all';
            setOpenScopeSetting(value);
            try {
              localStorage.setItem(SESSIONS_OPEN_SCOPE_KEY, value);
            } catch {
              // Best effort, like the row density above.
            }
            window.dispatchEvent(new CustomEvent(SESSIONS_OPEN_SCOPE_EVENT, { detail: value }));
          }}
          style={selectStyle}
        >
          <option value="all">All sessions</option>
          <option value="live">Running sessions only</option>
        </select>
      </div>
      <SessionPanelSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <CodexSessionsSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <WaitingSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <OpenQuestionsSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <AwaySetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <PullStateSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <RoomSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <RexLiveSetting rowStyle={rowStyle} labelStyle={labelStyle} selectStyle={selectStyle} />
      <div style={{ padding: '4px 16px 0', fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
        Session Preview — the lines under each row's title
      </div>
      <div style={rowStyle}>
        <span style={labelStyle} title="Which of the session's user prompts each row shows under its title. None hides the prompt line.">User prompt</span>
        <select
          value={sessionPreview.userPrompt}
          onChange={(e) => {
            const val = e.target.value as UserPromptPreview;
            setSessionPreview((p) => ({ ...p, userPrompt: val }));
            window.electronAPI.setSessionPreviewUserPrompt(val);
            if (saveCallback) saveCallback('sessionPreviewUserPrompt', val);
          }}
          style={selectStyle}
        >
          <option value="none">None</option>
          <option value="first">First</option>
          <option value="last">Last</option>
          <option value="both">First + Last</option>
        </select>
      </div>
      <div style={rowStyle}>
        <span style={labelStyle} title="Show the session's last assistant reply (◀ blue text) under each row. A saved list's recap line is not affected.">Last assistant reply</span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            aria-label="Last assistant reply"
            checked={sessionPreview.assistantReply}
            onChange={(e) => {
              const on = e.target.checked;
              setSessionPreview((p) => ({ ...p, assistantReply: on }));
              window.electronAPI.setSessionPreviewAssistantReply(on);
              if (saveCallback) saveCallback('sessionPreviewAssistantReply', on);
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: sessionPreview.assistantReply ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: sessionPreview.assistantReply ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        None + off shows the title only. A search still shows the line it matched.
      </div>
      <div style={rowStyle}>
        <span style={labelStyle} title="Uses Claude Code hooks to detect session state">Session Status <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(hooks)</span></span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={sessionStatusHooks}
            onChange={(e) => {
              const enabled = e.target.checked;
              setSessionStatusHooks(enabled);
              window.electronAPI.setSessionStatusHooksEnabled(enabled);
              setHookHealthNote(null);
              // The toggle installs or removes in the background (a
              // one-way message); look again once that has run.
              setTimeout(refreshHookHealth, 600);
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: sessionStatusHooks ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: sessionStatusHooks ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      {sessionStatusHooks && hookHealth && (() => {
        const view = hookHealthView(hookHealth);
        return (
          <div style={{ padding: '0 16px 6px', fontSize: FONT.sm }}>
            {view.lines.map((line) => (
              <div
                key={line}
                style={{ color: view.tone === 'ok' ? STATE.live.text : STATE.pin.text, overflowWrap: 'anywhere' }}
              >
                {line}
              </div>
            ))}
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '4px' }}>
              <button
                style={{
                  ...smallButtonStyle,
                  whiteSpace: 'nowrap',
                  opacity: view.reinstall.enabled && !hookHealthBusy ? 1 : 0.5,
                  cursor: view.reinstall.enabled && !hookHealthBusy ? 'pointer' : 'default',
                }}
                title={
                  view.reinstall.why ||
                  'Write the hook script again and register it in every account\'s settings.json, as CodeV does at start'
                }
                disabled={!view.reinstall.enabled || hookHealthBusy}
                onClick={reinstallHook}
              >
                Reinstall
              </button>
              <button
                style={{ ...smallButtonStyle, whiteSpace: 'nowrap' }}
                title="Read the hook script and each settings.json again"
                disabled={hookHealthBusy}
                onClick={() => {
                  setHookHealthNote(null);
                  refreshHookHealth();
                }}
              >
                Check again
              </button>
              {(hookHealthNote || view.reinstall.why) && (
                <span style={{ color: HINT_TEXT_COLOR }}>{hookHealthNote || view.reinstall.why}</span>
              )}
            </div>
          </div>
        );
      })()}
      <div style={rowStyle}>
        <span
          style={labelStyle}
          title="A small pill at the top of the screen (under the notch) while a running session waits for you. Click it to switch to that session; hover to list them."
        >
          Notch pill when a session needs you
        </span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={notchPill}
            onChange={(e) => {
              const enabled = e.target.checked;
              setNotchPill(enabled);
              window.electronAPI.setNotchPillEnabled(enabled);
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: notchPill ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: notchPill ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        Needs Session Status on. Click switches to the newest waiting session; hover lists them.
      </div>
      <div style={{ ...rowStyle, opacity: notchPill ? 1 : 0.5 }}>
        <span
          style={labelStyle}
          title="Installs a PermissionRequest hook in each account's settings.json. The pill then shows a permission prompt — the session, the tool and its input — with Allow and Deny. Nothing is approved without a click: after 110 s, or when you answer in the terminal, the terminal prompt decides as usual. A question with options can then also be answered in the conversation view (⌘O), the side panel and the remote page."
        >
          Answer permission prompts from the pill
        </span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: notchPill ? 'pointer' : 'default',
          }}
        >
          <input
            type="checkbox"
            checked={pillPermission}
            disabled={!notchPill}
            aria-label="Answer permission prompts from the pill"
            onChange={(e) => {
              const enabled = e.target.checked;
              setPillPermission(enabled);
              setPillPermissionError('');
              window.electronAPI
                .setPillPermissionEnabled(enabled)
                .then((r) => setPillPermissionError(r?.ok ? '' : r?.error || 'failed'))
                .catch((err: Error) => setPillPermissionError(err?.message || 'failed'));
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: pillPermission && notchPill ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: pillPermission && notchPill ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        {notchPill
          ? 'Allow / Deny on the pill, for background sessions too. No click within 110 s: the terminal asks as usual. Questions with options: also in ⌘O, the side panel and the remote page.'
          : 'Needs the notch pill on.'}
        {pillPermissionError ? ` Could not apply: ${pillPermissionError}` : ''}
      </div>
      <div style={rowStyle}>
        <span
          style={labelStyle}
          title="Claude Code deletes transcripts older than cleanupPeriodDays (its settings.json); after that a session cannot be resumed or read"
        >
          Keep a compressed archive of transcripts
        </span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={!!transcriptArchive?.enabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              setTranscriptArchive((p) => (p ? { ...p, enabled } : p));
              window.electronAPI
                .setTranscriptArchiveEnabled(enabled)
                .then(setTranscriptArchive)
                .catch(() => undefined);
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: transcriptArchive?.enabled ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: transcriptArchive?.enabled ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        Copies every transcript idle for 7+ days into ~/.config/codev/transcript-archive, zstd-compressed
        (about a fifth of the original size), so a session can still be resumed and read after Claude Code
        deletes it. The archive only grows: plan on roughly 1 GB per 4.5 GB of transcripts.
        {transcriptArchive?.lastRun &&
          ` Last run: ${transcriptArchive.lastRun.archived} copied, ${(
            transcriptArchive.lastRun.totalArchiveBytes / 1048576
          ).toFixed(0)} MB in the archive${transcriptArchive.lastRun.failed ? `, ${transcriptArchive.lastRun.failed} failed` : ''}.`}
        {transcriptArchive?.running && ' Archiving now…'}
      </div>
      <div style={rowStyle}>
        <span
          style={labelStyle}
          title="A notification when so much is swapped out that the Mac gets slow, and a second one before it can freeze. It names the session that uses most of the memory"
        >
          Warn before memory runs out
        </span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            aria-label="Warn before memory runs out"
            checked={memoryWarning}
            onChange={(e) => {
              const enabled = e.target.checked;
              setMemoryWarning(enabled);
              // A failed save leaves CodeV on the old value: show it.
              window.electronAPI
                .setMemoryWarningEnabled(enabled)
                .then(setMemoryWarning)
                .catch(() => setMemoryWarning(!enabled));
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: memoryWarning ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: memoryWarning ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        One notification when macOS has swapped out 40% of the memory’s size, one more at 60%, with the session
        that uses most and what it runs. A click opens the running sessions with their figures, where its heavy
        programs can be paused and continued. Looks every 30 seconds; off, it does not look at all.
      </div>
      <div style={rowStyle}>
        <span
          style={labelStyle}
          title="A saved list of the sessions running now, written when that set changes, every 15 minutes and on quit"
        >
          Auto-backup the running sessions
        </span>
        <label
          style={{
            position: 'relative',
            display: 'inline-block',
            width: '40px',
            height: '22px',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            aria-label="Auto-backup the running sessions"
            checked={autoBackup}
            onChange={(e) => {
              const enabled = e.target.checked;
              setAutoBackup(enabled);
              // A failed save leaves CodeV on the old value: show it.
              window.electronAPI
                .setSessionAutoBackupEnabled(enabled)
                .then((on) => {
                  setAutoBackup(on);
                  window.dispatchEvent(new Event(BACKUP_SETTING_EVENT));
                })
                .catch(() => setAutoBackup(!enabled));
            }}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: autoBackup ? THEME.primary : LINE.strong,
              borderRadius: RADIUS.round,
              transition: 'background-color 0.2s',
            }}
          />
          <span
            style={{
              position: 'absolute',
              top: '2px',
              left: autoBackup ? '20px' : '2px',
              width: '18px',
              height: '18px',
              backgroundColor: TEXT.bright,
              borderRadius: '50%',
              transition: 'left 0.2s',
            }}
          />
        </label>
      </div>
      <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        Saves the running sessions (both accounts, background ones too) as a list under Sessions → 🗂 →
        Auto backups, a minute after the set changes, every 15 minutes and when CodeV quits. An unchanged set
        is not saved again; the newest 10 are kept. After a restart of the Mac, a line above the list offers
        to reopen what was running before it; after a crash, open one here. "keep" turns it into a saved list. Backups are kept in their own file, so an older CodeV build
        still edits your saved lists.
      </div>
    </div>
  );
};

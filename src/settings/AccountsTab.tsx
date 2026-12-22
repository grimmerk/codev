/**
 * Settings → Accounts: the registered Claude Code accounts, sharing with the
 * anchor, the shell integration, and the Codex accounts.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { Fragment } from 'react';
import CodexAccountsSettings from '../CodexAccountsSettings';
import { FONT, HINT_TEXT_COLOR, STATE, TEXT } from '../ui-tokens';
import { memoryNotAppliedLabels, shellFileNotice } from '../accounts-sh-notice';
import {
  labelStyle,
  rowStyle,
  selectStyle,
  smallButtonStyle,
  THEME,
} from './styles';
import type { useAccounts } from './use-accounts';

type Props = ReturnType<typeof useAccounts>;

export const AccountsTab = ({
  accounts,
  accountsLoaded,
  accountsShellInstalled,
  shellFile,
  accountsError,
  setAccountsError,
  accountsNotice,
  setAccountsNotice,
  newAccountLabel,
  setNewAccountLabel,
  anchorNameInput,
  setAnchorNameInput,
  renamingLabel,
  setRenamingLabel,
  renameInput,
  setRenameInput,
  sharingLabel,
  shareStatus,
  syncableKeys,
  accountsBusy,
  accountsReadOnly,
  accountsLocked,
  accountsLockTip,
  exampleAccountLabel,
  refreshAccounts,
  runAccountOp,
  handleAddAccount,
  handleRemoveAccount,
  handleRenameAccount,
  setShareMemory,
  toggleSharing,
  handleShare,
  handleUnshare,
  handleSyncSetting,
  handleSetDefaultAccount,
  handleAccountsShellToggle,
}: Props) => {
  return (
    <div style={{ padding: '4px 0' }}>
      <div
        style={{
          padding: '2px 16px 6px',
          fontSize: FONT.sm,
          color: THEME.text.secondary,
        }}
      >
        Claude Code (Anthropic) accounts — each launches claude with its
        own config dir. Names are renameable labels; folders never move.
      </div>
      {accountsReadOnly && (
        <div style={{ padding: '0 16px 6px', fontSize: FONT.sm, color: STATE.warn.text }}>
          {accountsLockTip}.
        </div>
      )}
      {/* Only after a successful load — avoids flashing while the IPC
          call is in flight and contradicting an error message. */}
      {accountsLoaded && !accountsError && accounts.length === 0 && (
        <div
          style={{
            padding: '4px 16px',
            fontSize: FONT.md,
            color: THEME.text.secondary,
          }}
        >
          No accounts registered yet — your existing ~/.claude login stays
          the default. Add a second account below to go multi-account;
          your existing login is registered at the same time, with the
          name you set below.
        </div>
      )}
      {accounts.map((a) => (
        <Fragment key={a.label}>
        <div style={rowStyle}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={labelStyle} title={`Config dir: ${a.dir}`}>
              {a.label}
              {a.isCurrentDefault && (
                <span style={{ color: THEME.primary, fontSize: FONT.sm, marginLeft: '6px' }}>
                  default
                </span>
              )}
            </span>
            <span style={{ fontSize: FONT.sm, color: THEME.text.secondary }}>
              {a.loggedIn
                ? `${a.email || 'logged in'} — launch: ${
                    a.isCurrentDefault
                      ? `claude (or claude ${a.label})`
                      : `claude ${a.label}`
                  }`
                : `not logged in — log in & launch: claude ${a.label}`}
              {/* Name and folder can diverge (rename never moves
                  folders) — surface the folder when they do. */}
              {!a.dir.endsWith(`/.claude-${a.label}`) && (
                <span style={{ color: HINT_TEXT_COLOR }}>
                  {` · folder: ${a.dir.replace(/^\/Users\/[^/]+/, '~')}`}
                </span>
              )}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {renamingLabel === a.label ? (
              <>
                <input
                  value={renameInput}
                  onChange={(e) => setRenameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleRenameAccount(a.label, renameInput.trim());
                    } else if (e.key === 'Escape') {
                      // Cancels the rename only: the panel's own Esc
                      // (close Settings) must not see this one.
                      e.preventDefault();
                      e.stopPropagation();
                      setRenamingLabel(null);
                      // The field unmounts: keep focus inside Settings,
                      // so the next Esc reaches the panel.
                      setTimeout(() => {
                        document
                          .querySelector<HTMLElement>('[data-settings-panel] [data-settings-tab="accounts"]')
                          ?.focus({ preventScroll: true });
                      }, 0);
                    }
                  }}
                  autoFocus
                  style={{ ...selectStyle, cursor: 'text', width: '110px' }}
                />
                <button
                  style={smallButtonStyle}
                  onClick={() => handleRenameAccount(a.label, renameInput.trim())}
                  disabled={accountsLocked}
                  title={accountsReadOnly ? accountsLockTip : undefined}
                >
                  Save
                </button>
                <button
                  style={smallButtonStyle}
                  onClick={() => setRenamingLabel(null)}
                  disabled={accountsLocked}
                  title={accountsReadOnly ? accountsLockTip : undefined}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                {!a.isAnchor && (
                  <button
                    style={{
                      ...smallButtonStyle,
                      color:
                        sharingLabel === a.label
                          ? THEME.primary
                          : smallButtonStyle.color,
                    }}
                    onClick={() => toggleSharing(a.label)}
                    disabled={accountsBusy}
                    title="Share the anchor's CLAUDE.md / skills / commands with this account"
                  >
                        Sharing {sharingLabel === a.label ? '▾' : '▸'}
                  </button>
                )}
                <button
                  style={smallButtonStyle}
                  onClick={() => {
                    setRenamingLabel(a.label);
                    setRenameInput(a.label);
                  }}
                  disabled={accountsLocked}
                  title={accountsReadOnly ? accountsLockTip : "Rename the label — the folder never moves"}
                >
                  Rename
                </button>
                {!a.isCurrentDefault && (
                  <button
                    style={smallButtonStyle}
                    onClick={() => handleSetDefaultAccount(a.label)}
                    disabled={accountsLocked}
                    title={accountsReadOnly ? accountsLockTip : "Make bare `claude` resolve to this account"}
                  >
                    Set default
                  </button>
                )}
                {!a.isAnchor && (
                  <button
                    style={{ ...smallButtonStyle, color: THEME.button.warning }}
                    onClick={() => handleRemoveAccount(a.label)}
                    disabled={accountsLocked}
                    title={accountsReadOnly ? accountsLockTip : "Unregister only — folder, login & sessions stay on disk; re-add the same name to reattach"}
                  >
                    Remove
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {sharingLabel === a.label && (
          <div style={{ padding: '0 16px 8px 28px' }}>
            <div
              style={{
                fontSize: FONT.sm,
                color: THEME.text.secondary,
                paddingBottom: '4px',
              }}
            >
              Share from the anchor (~/.claude) — Link stays in sync;
              Copy is an independent fork
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '6px',
                fontSize: FONT.sm,
                // The panel sets no colour, so an unstyled label inherits
                // the platform default — black on this dark background.
                color: THEME.text.primary,
                padding: '2px 0 8px',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={!!a.shareMemoryWithAnchor}
                disabled={accountsLocked}
                title={accountsReadOnly ? accountsLockTip : undefined}
                onChange={(e) =>
                  setShareMemory(a.label, e.target.checked)
                }
                style={{ marginTop: '2px' }}
              />
              <span>
                Memory: share with the anchor, per project
                {memoryNotAppliedLabels(shellFile.now).has(a.label) && (
                  <span
                    style={{
                      color: THEME.button.warning,
                      display: 'block',
                    }}
                  >
                    Not applied: ~/.config/codev/accounts.sh on disk has
                    no memory redirect for "{a.label}" (another CodeV
                    build wrote it). See the note under Shell
                    integration.
                  </span>
                )}
                <span
                  style={{ color: THEME.text.secondary, display: 'block' }}
                >
                  Auto-memory is per project, and each account keeps its
                  own. This points "{a.label}" at the anchor's copy for
                  whichever repository a session starts in, so one
                  repository has one memory. Session transcripts stay
                  with this account. A session started outside CodeV and
                  outside the <code>claude {a.label}</code> launcher — a
                  bare <code>CLAUDE_CONFIG_DIR=… claude</code>, or the
                  IDE extension — keeps using this account's own memory
                  for that session; nothing breaks, it just does not see
                  the shared one.
                </span>
              </span>
            </label>
            {!shareStatus && (
              <div style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
                Loading…
              </div>
            )}
            {shareStatus &&
              (['claude-md', 'skills', 'commands'] as const).map(
                (item) => {
                  const st = shareStatus[item];
                  if (!st) return null;
                  const tilde = (p: string) =>
                    p.replace(/^\/Users\/[^/]+/, '~');
                  const desc =
                    st.state.kind === 'linked'
                      ? `linked → ${tilde(st.state.to || '')}`
                      : st.state.kind === 'broken-link'
                        ? 'BROKEN link'
                        : st.state.kind === 'mixed'
                          ? `mixed (${st.state.linked?.length ?? 0} linked, ${st.state.own?.length ?? 0} own)`
                          : st.state.kind === 'own'
                            ? 'own (not shared)'
                            : 'none';
                  return (
                    <div
                      key={item}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '3px 0',
                      }}
                    >
                      <span style={{ fontSize: FONT.md, color: TEXT.body }}>
                        {item}
                        <span
                          style={{
                            color: HINT_TEXT_COLOR,
                            marginLeft: '8px',
                            fontSize: FONT.sm,
                          }}
                        >
                          {desc}
                        </span>
                      </span>
                      <span style={{ display: 'flex', gap: '6px' }}>
                        {(st.state.kind === 'none' ||
                          st.state.kind === 'own') && (
                          <>
                            <button
                              style={smallButtonStyle}
                              onClick={() =>
                                handleShare(a.label, item, 'link')
                              }
                              disabled={accountsLocked}
                              title={accountsReadOnly ? accountsLockTip : "Symlink to the anchor's copy (stays in sync; existing content is backed up first)"}
                            >
                              Link
                            </button>
                            <button
                              style={smallButtonStyle}
                              onClick={() =>
                                handleShare(a.label, item, 'copy')
                              }
                              disabled={accountsLocked}
                              title={accountsReadOnly ? accountsLockTip : "Copy the anchor's version as an independent fork"}
                            >
                              Copy
                            </button>
                          </>
                        )}
                        {(st.state.kind === 'linked' ||
                          st.state.kind === 'broken-link') && (
                          <>
                            <button
                              style={smallButtonStyle}
                              onClick={() =>
                                handleUnshare(a.label, item, {})
                              }
                              disabled={accountsLocked}
                              title={accountsReadOnly ? accountsLockTip : "Remove the link — the anchor's copy is untouched"}
                            >
                              Unlink
                            </button>
                            {st.backups.length > 0 && (
                              <button
                                style={smallButtonStyle}
                                onClick={() =>
                                  handleUnshare(a.label, item, {
                                    restoreBackup: true,
                                  })
                                }
                                disabled={accountsLocked}
                                title={accountsReadOnly ? accountsLockTip : "Remove the link AND restore the content this account had before sharing"}
                              >
                                Unlink & restore
                              </button>
                            )}
                          </>
                        )}
                        {st.state.kind === 'mixed' && (
                          <span
                            style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}
                          >
                            per-entry — manage via codev account share
                            --entry
                          </span>
                        )}
                      </span>
                    </div>
                  );
                },
              )}
            {shareStatus && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '3px 0',
                }}
              >
                <span style={{ fontSize: FONT.md, color: TEXT.body }}>
                  settings
                  <span
                    style={{
                      color: HINT_TEXT_COLOR,
                      marginLeft: '8px',
                      fontSize: FONT.sm,
                    }}
                  >
                    copy a key from the anchor (one-time)
                  </span>
                </span>
                <span style={{ display: 'flex', gap: '6px' }}>
                  {syncableKeys.map((k) => (
                    <button
                      key={k}
                      style={smallButtonStyle}
                      onClick={() => handleSyncSetting(a.label, k)}
                      disabled={accountsLocked}
                      title={accountsReadOnly ? accountsLockTip : `Copy the anchor's ${k} into this account's settings.json`}
                    >
                      {k}
                    </button>
                  ))}
                </span>
              </div>
            )}
          </div>
        )}
        </Fragment>
      ))}

      {accountsLoaded && accounts.length === 0 && (
        <div style={rowStyle}>
          <span style={{ fontSize: FONT.md, color: THEME.text.secondary }}>
            …and your existing ~/.claude login will be named
          </span>
          <input
            value={anchorNameInput}
            onChange={(e) => setAnchorNameInput(e.target.value)}
            placeholder="main"
            disabled={accountsLocked}
            title={accountsReadOnly ? accountsLockTip : undefined}
            style={{ ...selectStyle, cursor: 'text', width: '110px' }}
          />
        </div>
      )}
      <div style={rowStyle}>
        <input
          value={newAccountLabel}
          onChange={(e) => setNewAccountLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleAddAccount();
          }}
          placeholder="account name (e.g. work)"
          style={{ ...selectStyle, cursor: 'text', width: '170px' }}
        />
        <button
          style={smallButtonStyle}
          onClick={handleAddAccount}
          disabled={accountsLocked}
          title={accountsReadOnly ? accountsLockTip : undefined}
        >
          Add account
        </button>
      </div>
      <div style={{ padding: '0 16px 4px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
        Add creates or attaches the folder ~/.claude-&lt;name&gt; — to
        attach an existing custom folder: codev account add &lt;name&gt;
        --dir &lt;folder&gt;
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>Shell integration (~/.zshrc)</span>
        <button
          style={smallButtonStyle}
          onClick={handleAccountsShellToggle}
          disabled={accountsLocked}
          title={accountsReadOnly ? accountsLockTip : undefined}
        >
          {accountsShellInstalled ? 'Uninstall' : 'Install'}
        </button>
      </div>

      {(() => {
        const n = shellFileNotice(
          shellFile.now,
          shellFile.atLaunch,
          shellFile.managed,
        );
        if (!n) return null;
        return (
          <div
            style={{
              padding: '4px 16px',
              fontSize: FONT.sm,
              color:
                n.level === 'warning'
                  ? THEME.button.warning
                  : THEME.text.secondary,
            }}
          >
            {n.text}
            {n.offerRewrite && (
              <button
                style={{ ...smallButtonStyle, marginLeft: '8px' }}
                disabled={accountsBusy}
                onClick={() =>
                  runAccountOp(async () => {
                    const r =
                      await window.electronAPI.regenerateAccountsSh();
                    if (!r.ok) {
                      setAccountsNotice('');
                      setAccountsError(
                        r.error || 'Failed to rewrite accounts.sh',
                      );
                      return;
                    }
                    await refreshAccounts();
                    setAccountsNotice(
                      'Rewrote ~/.config/codev/accounts.sh — open a new terminal tab for it to take effect.',
                    );
                  })
                }
              >
                Rewrite accounts.sh
              </button>
            )}
          </div>
        );
      })()}
      {accountsLoaded && (
        <CodexAccountsSettings
          claudeLabels={accounts.map((a) => a.label)}
          locked={accountsLocked}
          lockTip={accountsLockTip}
        />
      )}
      {(accountsError || accountsNotice) && (
        <div
          style={{
            padding: '4px 16px',
            fontSize: FONT.sm,
            color: accountsError ? THEME.button.warning : THEME.text.folder,
          }}
        >
          {accountsError || accountsNotice}
        </div>
      )}
      <div style={{ padding: '4px 16px', fontSize: FONT.sm, color: THEME.text.secondary }}>
        Registry: ~/.config/codev/accounts.json
        {accounts.length > 0 &&
          (accountsShellInstalled
            ? ` — launch any account above by its name: claude ${exampleAccountLabel} and claude-${exampleAccountLabel} are equivalent`
            : ' — install Shell integration above to launch accounts by name from the terminal')}
      </div>
    </div>
  );
};

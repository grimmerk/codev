/**
 * Settings → Accounts → Codex accounts (docs/codex-accounts-design.md):
 * the Codex CLI accounts (one CODEX_HOME each), the Codex account each Claude
 * account's sessions use by default, and the work-organisation rule.
 * Self-contained: its own state and IPC, so popup.tsx only places it.
 */
import { useEffect, useState } from 'react';

import { buttonStyle, FONT, LINE, STATE, SURFACE, TEXT } from './ui-tokens';

type CodexState = Awaited<ReturnType<Window['electronAPI']['getCodexAccounts']>>;

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '3px 16px',
  fontSize: FONT.sm,
  color: TEXT.body,
};

const inputStyle: React.CSSProperties = {
  backgroundColor: SURFACE.control,
  color: TEXT.body,
  border: `1px solid ${LINE.default}`,
  borderRadius: '4px',
  padding: '3px 6px',
  fontSize: FONT.sm,
  outline: 'none',
};

const noteStyle: React.CSSProperties = {
  padding: '2px 16px 6px',
  fontSize: FONT.sm,
  color: TEXT.secondary,
};

const tilde = (p: string, home: string): string =>
  home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p;

const CodexAccountsSettings = ({
  claudeLabels,
  locked,
  lockTip,
}: {
  /** The Claude accounts, for the per-account default. */
  claudeLabels: string[];
  locked: boolean;
  lockTip?: string;
}) => {
  const [state, setState] = useState<CodexState | null>(null);
  const [home, setHome] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newHome, setNewHome] = useState('');
  const [newOrg, setNewOrg] = useState('');
  const [newOrgCodex, setNewOrgCodex] = useState('');
  const [newOrgEnforce, setNewOrgEnforce] = useState(false);

  const refresh = async () => {
    const s = await window.electronAPI.getCodexAccounts();
    setState(s);
    if (!s.ok) setError(s.error || 'Failed to load Codex accounts');
  };

  useEffect(() => {
    window.electronAPI.getHomeDir().then(setHome).catch(() => undefined);
  }, []);
  // Again whenever the Claude accounts change: a rename keeps its default
  // in the registry under the new label, which this view must re-read.
  const claudeKey = claudeLabels.join('\n');
  useEffect(() => {
    refresh();
  }, [claudeKey]);

  const run = async (
    op: () => Promise<{ ok: boolean; error?: string }>,
    done: string,
  ) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await op();
      if (r.ok) setNotice(done);
      else setError(r.error || 'Failed');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disabled = locked || busy;
  const list = state?.ok ? state.codexAccounts || [] : [];
  const defaults = state?.ok ? state.defaults || {} : {};
  const orgs = state?.ok ? Object.entries(state.orgs || {}) : [];
  const enforcedOrgs = new Set(state?.ok ? state.enforcedOrgs || [] : []);
  const afterDefault =
    'Applies to Claude sessions launched from now on: it is their default Codex account (open a new terminal tab).';
  const afterOrg =
    'Applies to Claude sessions launched from now on, and, in a patched Codex plugin (design doc §5.5), to its commands in that repository, also in sessions already running.';
  const afterOrgRemoved =
    "Sessions launched from now on, and the patched plugin's per-command check, no longer use this rule.";
  const afterDefaultCleared =
    'Sessions of this Claude account launched from now on keep CODEX_HOME as their shell has it, unless a work organisation applies or --codex <account> is given at launch.';

  return (
    <div style={{ borderTop: `1px solid ${LINE.default}`, marginTop: '8px', paddingTop: '6px' }}>
      <div style={{ ...rowStyle, fontWeight: 600 }}>Codex accounts</div>
      <div style={noteStyle}>
        One CODEX_HOME per Codex CLI account. A Claude session launched by CodeV or
        by <code>claude &lt;account&gt;</code> runs with the Codex account chosen below, so the
        Codex plugin inside it uses that account by default. Only a locally patched Codex plugin
        (design doc §5.5) re-checks the repository of each command, so that a work-organisation
        repository uses its work account even in a session launched on another one.
      </div>

      {list.map((a) => (
        <div key={a.label} style={rowStyle} title={a.realHome || a.home}>
          <span style={{ minWidth: '70px', fontWeight: 600 }}>{a.label}</span>
          <span style={{ flex: 1, color: TEXT.secondary }}>
            {tilde(a.home, home)}
            {a.realHome && (
              <span style={{ color: STATE.danger.text }}>
                {` — now resolves to ${tilde(a.realHome, home)}; launches use that folder`}
              </span>
            )}
            {a.hasLogin ? '' : ` — not logged in: codex ${a.label} login --device-auth`}
          </span>
          <button
            style={buttonStyle('danger')}
            disabled={disabled}
            aria-label={`Remove Codex account ${a.label}`}
            title={lockTip || 'Unregister; the folder and its login stay on disk'}
            onClick={() => {
              // Removing also clears every default and rule that named it.
              const cleared = [
                ...Object.entries(defaults)
                  .filter(([, l]) => l === a.label)
                  .map(([cl]) => `the default of claude ${cl}`),
                ...orgs.filter(([, l]) => l === a.label).map(([org]) => `the rule for ${org}`),
              ];
              run(
                () => window.electronAPI.removeCodexAccount(a.label),
                `Removed Codex account "${a.label}" — ${a.home} kept on disk.` +
                  (cleared.length ? ` Also cleared ${cleared.join(', ')}.` : ''),
              );
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <div style={rowStyle}>
        <input
          style={{ ...inputStyle, width: '90px' }}
          placeholder="label"
          value={newLabel}
          disabled={disabled}
          onChange={(e) => setNewLabel(e.target.value.trim())}
        />
        <input
          style={{ ...inputStyle, flex: 1 }}
          placeholder={`CODEX_HOME (default ~/.codex-${newLabel || '<label>'})`}
          value={newHome}
          disabled={disabled}
          onChange={(e) => setNewHome(e.target.value)}
        />
        <button
          style={buttonStyle()}
          disabled={disabled || !newLabel}
          title={lockTip}
          onClick={() =>
            run(async () => {
              const r = await window.electronAPI.addCodexAccount(
                newLabel,
                newHome.trim() || undefined,
              );
              if (r.ok) {
                setNewLabel('');
                setNewHome('');
              }
              return r;
            }, `Added Codex account "${newLabel}". Log in with: codex ${newLabel} login --device-auth (in a new terminal tab).`)
          }
        >
          Add
        </button>
      </div>

      {list.length > 0 && (
        <>
          <div style={{ ...rowStyle, marginTop: '6px', color: TEXT.secondary }}>
            Default per Claude account (when no work organisation applies)
          </div>
          {claudeLabels.map((cl) => (
            <div key={cl} style={rowStyle}>
              <span style={{ minWidth: '120px' }}>claude {cl}</span>
              <select
                style={inputStyle}
                aria-label={`Default Codex account for claude ${cl}`}
                disabled={disabled}
                value={defaults[cl] || ''}
                onChange={(e) =>
                  run(
                    () =>
                      window.electronAPI.setDefaultCodex(cl, e.target.value || null),
                    `${e.target.value ? `claude ${cl} → codex ${e.target.value}` : `claude ${cl}: no default Codex account`}. ${e.target.value ? afterDefault : afterDefaultCleared}`,
                  )
                }
              >
                <option value="">(none — keep CODEX_HOME as inherited)</option>
                {list.map((a) => (
                  <option key={a.label} value={a.label}>
                    codex {a.label}
                  </option>
                ))}
              </select>
            </div>
          ))}

          <div style={{ ...rowStyle, marginTop: '6px', color: TEXT.secondary }}>
            Work organisations: a repository with a remote owned by one of them uses its
            Codex account. An explicit per-command <code>--codex</code> in a locally patched Codex
            plugin (design doc §5.5) can choose another one, unless the rule is enforced.
          </div>
          {orgs.map(([org, l]) => (
            <div key={org} style={rowStyle}>
              <span style={{ minWidth: '120px' }}>{org}</span>
              <span style={{ flex: 1 }}>→ codex {l}</span>
              <label
                style={{ display: 'flex', alignItems: 'center', gap: '4px' }}
                title="Enforced: nothing overrides this rule, not even an explicit per-command --codex in a locally patched Codex plugin (design doc §5.5)"
              >
                <input
                  type="checkbox"
                  aria-label={`Enforce the rule for ${org}`}
                  disabled={disabled}
                  checked={enforcedOrgs.has(org)}
                  onChange={(e) => {
                    const on = e.target.checked;
                    run(
                      () => window.electronAPI.setCodexOrg(org, l, on),
                      on
                        ? `The rule for "${org}" is enforced: nothing overrides it.`
                        : `The rule for "${org}" is no longer enforced: an explicit per-command --codex in a locally patched Codex plugin (design doc §5.5) can choose another account.`,
                    );
                  }}
                />
                enforce
              </label>
              <button
                style={buttonStyle('danger')}
                disabled={disabled}
                title={lockTip}
                onClick={() =>
                  run(
                    () => window.electronAPI.setCodexOrg(org, null),
                    `Removed the rule for "${org}". ${afterOrgRemoved}`,
                  )
                }
              >
                Remove
              </button>
            </div>
          ))}
          <div style={rowStyle}>
            <input
              style={{ ...inputStyle, width: '120px' }}
              placeholder="organisation"
              value={newOrg}
              disabled={disabled}
              onChange={(e) => setNewOrg(e.target.value.trim())}
            />
            <select
              style={inputStyle}
              aria-label="Codex account for the new work-organisation rule"
              disabled={disabled}
              value={newOrgCodex}
              onChange={(e) => setNewOrgCodex(e.target.value)}
            >
              <option value="">codex account…</option>
              {list.map((a) => (
                <option key={a.label} value={a.label}>
                  codex {a.label}
                </option>
              ))}
            </select>
            <label
              style={{ display: 'flex', alignItems: 'center', gap: '4px' }}
              title="Enforced: nothing overrides this rule, not even an explicit per-command --codex in a locally patched Codex plugin (design doc §5.5)"
            >
              <input
                type="checkbox"
                aria-label="Enforce the new rule"
                disabled={disabled}
                checked={newOrgEnforce}
                onChange={(e) => setNewOrgEnforce(e.target.checked)}
              />
              enforce
            </label>
            <button
              style={buttonStyle()}
              disabled={disabled || !newOrg || !newOrgCodex}
              title={lockTip}
              onClick={() =>
                run(async () => {
                  // Re-adding an existing enforced rule (to change its account)
                  // keeps the enforcement; turning it off is the row's checkbox.
                  const keep = enforcedOrgs.has(newOrg.toLowerCase());
                  const r = await window.electronAPI.setCodexOrg(
                    newOrg,
                    newOrgCodex,
                    newOrgEnforce || keep,
                  );
                  if (r.ok) {
                    setNewOrg('');
                    setNewOrgCodex('');
                    setNewOrgEnforce(false);
                  }
                  return r;
                }, `Repositories owned by "${newOrg.toLowerCase()}" → codex ${newOrgCodex}. ${afterOrg}`)
              }
            >
              Add rule
            </button>
          </div>
          <div style={noteStyle}>
            Session default for one launch: <code>claude &lt;account&gt; --codex &lt;codex-account&gt;</code>
            (a work-organisation repository still uses its rule). Check a folder:{' '}
            <code>codev account codex which [dir]</code>.
          </div>
        </>
      )}

      {(error || notice) && (
        <div style={{ ...noteStyle, color: error ? STATE.danger.text : TEXT.secondary }}>
          {error || notice}
        </div>
      )}
    </div>
  );
};

export default CodexAccountsSettings;

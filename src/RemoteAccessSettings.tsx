/** Settings → Remote: remote access to CodeV over Tailscale Serve (src/remote-access/). */
import { useEffect, useState } from 'react';

type RemoteAccessState = Awaited<ReturnType<Window['electronAPI']['getRemoteAccessState']>>;

const THEME = {
  primary: '#00BCD4',
  text: { primary: '#E9E9E9', secondary: '#A0A0A0' },
  warning: '#e05252',
  ok: '#6A9955',
};

const rowStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '4px 16px',
  gap: '8px',
};

const labelStyle: React.CSSProperties = { fontSize: '14px', color: THEME.text.primary };

const inputStyle: React.CSSProperties = {
  backgroundColor: '#333',
  color: THEME.text.primary,
  border: '1px solid #555',
  borderRadius: '4px',
  padding: '4px 8px',
  fontSize: '13px',
  outline: 'none',
};

const buttonStyle: React.CSSProperties = {
  backgroundColor: '#333',
  color: THEME.text.primary,
  border: '1px solid #555',
  borderRadius: '4px',
  padding: '3px 10px',
  fontSize: '12px',
  cursor: 'pointer',
  outline: 'none',
};

const noteStyle: React.CSSProperties = {
  padding: '2px 16px 6px',
  fontSize: '11px',
  color: THEME.text.secondary,
};

/** Show the pairing link without its secret. */
const maskToken = (url: string): string => url.replace(/([?&]t=)[^&]+/, '$1••••••••');

const RemoteAccessSettings = () => {
  const [state, setState] = useState<RemoteAccessState | null>(null);
  const [busy, setBusy] = useState(false);
  const [localPort, setLocalPort] = useState('');
  const [httpsPort, setHttpsPort] = useState('');
  const [logins, setLogins] = useState('');
  const [notice, setNotice] = useState('');

  const apply = (s: RemoteAccessState | null) => {
    if (!s) return;
    setState(s);
    setLocalPort(String(s.localPort));
    setHttpsPort(String(s.httpsPort));
    setLogins(s.allowedLogins.join(', '));
  };

  const run = async (op: () => Promise<RemoteAccessState>) => {
    setBusy(true);
    setNotice('');
    try {
      apply(await op());
    } catch (err: any) {
      setNotice(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    run(() => window.electronAPI.getRemoteAccessState());
  }, []);

  const opts = () => ({
    localPort: Number(localPort),
    httpsPort: Number(httpsPort),
    allowedLogins: logins
      .split(',')
      .map((l) => l.trim())
      .filter(Boolean),
  });

  const enabled = !!state?.enabled;
  const dirty =
    !!state &&
    (String(state.localPort) !== localPort ||
      String(state.httpsPort) !== httpsPort ||
      state.allowedLogins.join(', ') !== logins);
  const unavailable = state?.tailscale !== undefined && state.tailscale !== 'running';

  return (
    <div style={{ padding: '4px 0' }}>
      <div style={noteStyle}>
        Open your Sessions list in a browser on your phone or another computer, over
        Tailscale Serve — reachable from your own tailnet only, never the public
        internet. Each device needs the pairing link once.
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>Remote access</span>
        <label style={{ position: 'relative', display: 'inline-block', width: '40px', height: '22px', cursor: busy ? 'wait' : 'pointer' }}>
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || !state || (unavailable && !enabled)}
            onChange={(e) =>
              run(() =>
                e.target.checked
                  ? window.electronAPI.enableRemoteAccess(opts())
                  : window.electronAPI.disableRemoteAccess(),
              )
            }
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span style={{ position: 'absolute', inset: 0, backgroundColor: enabled ? THEME.primary : '#555', borderRadius: '11px', transition: 'background-color 0.2s' }} />
          <span style={{ position: 'absolute', top: '2px', left: enabled ? '20px' : '2px', width: '18px', height: '18px', backgroundColor: '#fff', borderRadius: '50%', transition: 'left 0.2s' }} />
        </label>
      </div>

      <div style={rowStyle}>
        <span style={{ ...labelStyle, fontSize: '13px' }} title="CodeV's server listens on 127.0.0.1 only, at this port">
          Local port
        </span>
        <input
          value={localPort}
          onChange={(e) => setLocalPort(e.target.value.replace(/[^0-9]/g, ''))}
          disabled={busy}
          style={{ ...inputStyle, width: '80px' }}
        />
      </div>
      <div style={rowStyle}>
        <span style={{ ...labelStyle, fontSize: '13px' }} title="The HTTPS port on your tailnet name; 443 and 17800–17849 are refused">
          Tailnet HTTPS port
        </span>
        <input
          value={httpsPort}
          onChange={(e) => setHttpsPort(e.target.value.replace(/[^0-9]/g, ''))}
          disabled={busy}
          style={{ ...inputStyle, width: '80px' }}
        />
      </div>
      <div style={rowStyle}>
        <span style={{ ...labelStyle, fontSize: '13px' }} title="Tailnet logins allowed in, comma-separated; empty means this Mac's own login">
          Allowed logins
        </span>
        <input
          value={logins}
          onChange={(e) => setLogins(e.target.value)}
          disabled={busy}
          placeholder="this Mac's tailnet login"
          style={{ ...inputStyle, width: '190px' }}
        />
      </div>
      {enabled && dirty && (
        <div style={rowStyle}>
          <span style={{ fontSize: '11px', color: THEME.text.secondary }}>Changed — apply to restart with these values</span>
          <button style={buttonStyle} disabled={busy} onClick={() => run(() => window.electronAPI.enableRemoteAccess(opts()))}>
            Apply
          </button>
        </div>
      )}

      {state && (
        <div style={{ padding: '4px 16px', fontSize: '12px', color: state.serve === 'ours' && enabled ? THEME.ok : THEME.text.secondary }}>
          {busy ? 'Working…' : state.message}
        </div>
      )}
      {(state?.error || notice) && (
        <div style={{ padding: '2px 16px', fontSize: '12px', color: THEME.warning }}>{state?.error || notice}</div>
      )}

      {enabled && state && (
        <>
          {state.pairingUrl && (
            <div style={{ ...rowStyle, alignItems: 'flex-start' }}>
              <span
                style={{ fontSize: '12px', fontFamily: 'monospace', color: THEME.text.primary, wordBreak: 'break-all', flex: 1 }}
                title="The pairing link; the token is hidden here"
              >
                {maskToken(state.pairingUrl)}
              </span>
            </div>
          )}
          <div style={{ ...rowStyle, justifyContent: 'flex-start' }}>
            {/* No link while something else may answer there; state.message says why. */}
            {state.pairingUrl && (
              <button
                style={buttonStyle}
                onClick={async () => {
                  const ok = await window.electronAPI.copyText(state.pairingUrl);
                  setNotice('');
                  if (ok) setState({ ...state, message: 'Pairing link copied — open it once on the other device.' });
                }}
              >
                Copy pairing link
              </button>
            )}
            <button
              style={buttonStyle}
              disabled={busy}
              title="New token: every paired device must open the new link"
              onClick={() => run(() => window.electronAPI.rotateRemoteAccessToken())}
            >
              Rotate token
            </button>
            <button style={buttonStyle} disabled={busy} onClick={() => run(() => window.electronAPI.getRemoteAccessState())}>
              Refresh
            </button>
          </div>
          {state.pairingUrl && (
            <div style={noteStyle}>
              The link carries a secret: send it only to yourself. Opening it sets a cookie and
              removes the secret from the address bar. Rotate token unpairs every device.
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default RemoteAccessSettings;

import React, { useEffect, useState } from 'react';
import { isDebug } from './utility';

import { DEFAULT_AI_ASSISTANT_PROMPT } from './ai-assistant-prompt';

// Default prompt to show in form is imported from ai-assistant-prompt.ts

const styles = {
  container: {
    display: 'flex',
    flexDirection: 'column' as 'column',
    padding: '20px',
    backgroundColor: '#1e1e1e',
    color: '#e1e1e1',
    fontFamily: 'Arial, sans-serif',
    borderRadius: '5px',
    boxShadow: '0 4px 8px rgba(0, 0, 0, 0.2)',
    maxWidth: '800px',
    margin: '0 auto',
  },
  title: {
    fontSize: '20px',
    fontWeight: 'bold' as 'bold',
    marginBottom: '20px',
    textAlign: 'center' as 'center',
  },
  form: {
    display: 'flex',
    flexDirection: 'column' as 'column',
    gap: '15px',
  },
  label: {
    display: 'flex',
    flexDirection: 'column' as 'column',
    gap: '5px',
    fontSize: '14px',
  },
  textarea: {
    backgroundColor: '#2d2d2d',
    border: '1px solid #444',
    borderRadius: '4px',
    padding: '10px',
    color: '#e1e1e1',
    fontFamily: 'monospace',
    fontSize: '14px',
    lineHeight: '1.4',
    minHeight: '300px',
    resize: 'vertical' as 'vertical',
  },
  input: {
    backgroundColor: '#2d2d2d',
    border: '1px solid #444',
    borderRadius: '4px',
    padding: '8px',
    color: '#e1e1e1',
    fontFamily: 'Arial, sans-serif',
    fontSize: '14px',
  },
  buttonContainer: {
    display: 'flex',
    justifyContent: 'space-between',
    marginTop: '20px',
  },
  button: {
    backgroundColor: '#0078d7',
    color: 'white',
    border: 'none',
    borderRadius: '4px',
    padding: '8px 16px',
    fontSize: '14px',
    cursor: 'pointer',
    transition: 'background-color 0.2s',
  },
  resetButton: {
    backgroundColor: '#d74c0e',
  },
  infoText: {
    fontSize: '12px',
    color: '#999',
    marginTop: '5px',
  },
  statusMessage: {
    marginTop: '10px',
    padding: '8px',
    borderRadius: '4px',
    textAlign: 'center' as 'center',
  },
  success: {
    backgroundColor: 'rgba(40, 167, 69, 0.2)',
    border: '1px solid rgba(40, 167, 69, 0.3)',
    color: '#28a745',
  },
  error: {
    backgroundColor: 'rgba(220, 53, 69, 0.2)',
    border: '1px solid rgba(220, 53, 69, 0.3)',
    color: '#dc3545',
  },
};

interface AIAssistantSettingsFormProps {
  onClose: () => void;
}

// The local server's URL, from main via the preload (src/instance.ts).
const SERVER_URL = window.electronAPI.serverUrl;
const CUSTOM_MODEL = '__custom__';

const AIAssistantSettingsForm: React.FC<AIAssistantSettingsFormProps> = ({
  onClose,
}) => {
  const [customPrompt, setCustomPrompt] = useState<string>('');
  const [apiKey, setApiKey] = useState<string>('');
  const [leftClickBehavior, setLeftClickBehavior] =
    useState<string>('switcher_window');
  const [status, setStatus] = useState<{
    message: string;
    type: 'success' | 'error';
  } | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  // Options kept in electron-settings (see ai-assistant-options.ts)
  const [modelOptions, setModelOptions] = useState<
    { id: string; label: string }[]
  >([]);
  const [modelChoice, setModelChoice] = useState<string>(''); // an id or CUSTOM_MODEL
  const [customModel, setCustomModel] = useState<string>('');
  const [captureSelection, setCaptureSelection] = useState<boolean>(true);
  const [openNearCursor, setOpenNearCursor] = useState<boolean>(false);
  const [accessibilityTrusted, setAccessibilityTrusted] =
    useState<boolean>(false);
  const [isMac, setIsMac] = useState<boolean>(true);

  useEffect(() => {
    fetchSettings();
    fetchAIOptions();
  }, []);

  const fetchAIOptions = async () => {
    try {
      const info = await window.electronAPI.getAIAssistantOptions();
      setModelOptions(info.modelOptions);
      const known = info.modelOptions.some((m) => m.id === info.options.model);
      if (known) {
        setModelChoice(info.options.model);
      } else {
        setModelChoice(CUSTOM_MODEL);
        setCustomModel(info.options.model);
      }
      setCaptureSelection(info.options.captureSelection);
      setOpenNearCursor(info.options.openNearCursor);
      setAccessibilityTrusted(info.accessibilityTrusted);
      setIsMac(info.isMac);
    } catch (error) {
      if (isDebug) {
        console.error('Error fetching AI options:', error);
      }
    }
  };

  const handleGrantAccessibility = async () => {
    const trusted = await window.electronAPI.requestAccessibilityAccess();
    setAccessibilityTrusted(trusted);
  };

  const fetchSettings = async () => {
    try {
      setIsLoading(true);
      const response = await fetch(`${SERVER_URL}/ai-assistant-settings`);

      if (response.ok) {
        const settings = await response.json();
        if (settings) {
          setCustomPrompt(settings.customPrompt ?? DEFAULT_AI_ASSISTANT_PROMPT);
          setApiKey(settings.apiKey || '');
          setLeftClickBehavior(settings.leftClickBehavior || 'switcher_window');
        } else {
          setCustomPrompt(DEFAULT_AI_ASSISTANT_PROMPT);
        }
      } else {
        throw new Error('Failed to fetch settings');
      }
    } catch (error) {
      if (isDebug) {
        console.error('Error fetching settings:', error);
      }
      setStatus({
        message: 'Failed to load settings. Please try again.',
        type: 'error',
      });
      setCustomPrompt(DEFAULT_AI_ASSISTANT_PROMPT);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    try {
      setStatus(null);

      if (modelChoice === CUSTOM_MODEL && customModel.trim() === '') {
        setStatus({
          message: 'Enter a model id, or pick one from the list.',
          type: 'error',
        });
        return;
      }

      const response = await fetch(`${SERVER_URL}/ai-assistant-settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          customPrompt,
          apiKey,
          leftClickBehavior,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save settings');
      }

      await window.electronAPI.setAIAssistantOptions({
        model: modelChoice === CUSTOM_MODEL ? customModel : modelChoice,
        captureSelection,
        openNearCursor,
      });

      setStatus({
        message: 'Settings saved successfully!',
        type: 'success',
      });
    } catch (error) {
      if (isDebug) {
        console.error('Error saving settings:', error);
      }
      setStatus({
        message: 'Failed to save settings. Please try again.',
        type: 'error',
      });
    }
  };

  const handleReset = () => {
    setCustomPrompt(DEFAULT_AI_ASSISTANT_PROMPT);
    setStatus(null);
  };

  if (isLoading) {
    return (
      <div style={styles.container}>
        <div style={styles.title}>Loading settings...</div>
      </div>
    );
  }

  return (
    <div style={styles.container}>
      <div style={styles.title}>AI Assistant Settings</div>

      <form style={styles.form} onSubmit={handleSubmit}>
        <label style={styles.label}>
          Model:
          <select
            style={styles.input}
            value={modelChoice}
            onChange={(e) => setModelChoice(e.target.value)}
          >
            {modelOptions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            <option value={CUSTOM_MODEL}>Other model id…</option>
          </select>
          {modelChoice === CUSTOM_MODEL && (
            <input
              style={styles.input}
              type="text"
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="e.g. claude-sonnet-5-5"
            />
          )}
          <div style={styles.infoText}>
            Used by AI Insight (⌃⌘E) and AI Chat (⌃⌘C). A model id typed here
            is sent as is, without an effort level.
          </div>
        </label>

        {isMac && (
          <div style={styles.label}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="checkbox"
                checked={captureSelection}
                onChange={(e) => setCaptureSelection(e.target.checked)}
              />
              Capture selection automatically (no ⌘C needed before ⌃⌘E)
            </label>
            <div style={styles.infoText}>
              Reads the text selected in the front app; if that app does not
              expose it, CodeV presses ⌘C for you and then puts your clipboard
              back. Needs Accessibility permission. Without it, ⌃⌘E uses the
              clipboard as before.
              <br />
              Accessibility permission:{' '}
              {accessibilityTrusted ? (
                <span style={{ color: '#28a745' }}>granted</span>
              ) : (
                <>
                  <span style={{ color: '#dc3545' }}>not granted</span>{' '}
                  <button
                    type="button"
                    style={{ ...styles.button, padding: '2px 8px', fontSize: '12px' }}
                    onClick={handleGrantAccessibility}
                  >
                    Grant access…
                  </button>
                </>
              )}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="checkbox"
                checked={openNearCursor}
                onChange={(e) => setOpenNearCursor(e.target.checked)}
              />
              Open the Insight window next to the mouse pointer
            </label>
          </div>
        )}

        <label style={styles.label}>
          Custom Prompt Template for Getting Insight:
          <textarea
            style={styles.textarea}
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="Enter your custom prompt template..."
          />
          <div style={styles.infoText}>
            Use {'{selected_text}'} as a placeholder for the code or text to be
            analyzed.
            <br />
            <span
              style={{
                marginTop: '5px',
                fontStyle: 'italic',
                display: 'block',
              }}
            >
              Note: If the prompt template is empty, the app will immediately
              open in chat mode with your selected code, without generating an
              AI insight. This is useful for directly asking questions about
              your code.
            </span>
          </div>
        </label>

        <div style={styles.buttonContainer}>
          <button
            type="button"
            onClick={handleReset}
            style={{ ...styles.button, ...styles.resetButton }}
          >
            Reset to Default
          </button>

          <div>
            <button
              type="button"
              onClick={onClose}
              style={{
                ...styles.button,
                backgroundColor: '#6c757d',
                marginRight: '10px',
              }}
            >
              Cancel
            </button>

            <button type="submit" style={styles.button}>
              Save Settings
            </button>
          </div>
        </div>
      </form>

      {status && (
        <div
          style={{
            ...styles.statusMessage,
            ...(status.type === 'success' ? styles.success : styles.error),
          }}
        >
          {status.message}
        </div>
      )}
    </div>
  );
};

export default AIAssistantSettingsForm;

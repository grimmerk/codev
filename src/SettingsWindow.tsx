import React, { useState } from 'react';
import * as ReactDOM from 'react-dom/client';
import AIAssistantSettingsForm from './AIAssistantSettingsForm';
import ApiKeySettingsForm from './ApiKeySettingsForm';
import IDESettingsForm from './IDESettingsForm';
import LeftClickSettingsForm from './LeftClickSettingsForm';
import { SCROLLBAR_CSS, SURFACE, TEXT } from './ui-tokens';

enum SettingsType {
  AI_ASSISTANT_SETTING = 'ai_assistant_setting',
  API_KEY = 'apiKey',
  LEFT_CLICK = 'leftClick',
  IDE_PREFERENCE = 'idePreference',
}

// Styles for the main container
const styles = {
  container: {
    display: 'flex',
    flexDirection: 'column' as 'column',
    height: '100vh',
    width: '100vw',
    backgroundColor: SURFACE.list,
    color: TEXT.primary,
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    padding: '20px',
    boxSizing: 'border-box' as 'border-box',
  },
};

interface SettingsWindowProps {
  initialSettingsType?: SettingsType;
}

const SettingsWindow: React.FC<SettingsWindowProps> = ({
  initialSettingsType = SettingsType.AI_ASSISTANT_SETTING,
}) => {
  const [activeSettings, setActiveSettings] =
    useState<SettingsType>(initialSettingsType);

  const closeWindow = () => {
    window.close();
  };

  const renderSettingsForm = () => {
    switch (activeSettings) {
      case SettingsType.AI_ASSISTANT_SETTING:
        return <AIAssistantSettingsForm onClose={closeWindow} />;
      case SettingsType.API_KEY:
        return <ApiKeySettingsForm onClose={closeWindow} />;
      case SettingsType.LEFT_CLICK:
        return <LeftClickSettingsForm onClose={closeWindow} />;
      case SettingsType.IDE_PREFERENCE:
        return <IDESettingsForm onClose={closeWindow} />;
      default:
        return <div>Unknown settings type</div>;
    }
  };

  return <div style={styles.container}>{renderSettingsForm()}</div>;
};

// Initialize the app when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
  // Try to get the settings type from URL parameters
  const urlParams = new URLSearchParams(window.location.search);
  const settingsType =
    (urlParams.get('type') as SettingsType) ||
    SettingsType.AI_ASSISTANT_SETTING;

  const scrollbarStyle = document.createElement('style');
  scrollbarStyle.textContent = SCROLLBAR_CSS;
  document.head.appendChild(scrollbarStyle);

  const root = ReactDOM.createRoot(document.getElementById('settings-root'));
  root.render(<SettingsWindow initialSettingsType={settingsType} />);

  // Listen for IPC events to switch between settings types
  window.electronAPI.onOpenAIAssistantSettings(() => {
    const root = ReactDOM.createRoot(document.getElementById('settings-root'));
    root.render(
      <SettingsWindow
        initialSettingsType={SettingsType.AI_ASSISTANT_SETTING}
      />,
    );
  });

  window.electronAPI.onOpenApiKeySettings(() => {
    const root = ReactDOM.createRoot(document.getElementById('settings-root'));
    root.render(<SettingsWindow initialSettingsType={SettingsType.API_KEY} />);
  });

  window.electronAPI.onOpenLeftClickSettings(() => {
    const root = ReactDOM.createRoot(document.getElementById('settings-root'));
    root.render(
      <SettingsWindow initialSettingsType={SettingsType.LEFT_CLICK} />,
    );
  });
  
  window.electronAPI.onOpenIDESettings(() => {
    const root = ReactDOM.createRoot(document.getElementById('settings-root'));
    root.render(
      <SettingsWindow initialSettingsType={SettingsType.IDE_PREFERENCE} />,
    );
  });
});

export default SettingsWindow;

/**
 * The Projects tab: the search box and the list of project folders
 * (react-select).
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useLayoutEffect, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import Highlighter from 'react-highlight-words';
import Select from 'react-select';
import { interpretSearchBox } from '../commands';
import type { ProjectOption } from '../project-rows';
import {
  FONT,
  LINE,
  RADIUS,
  RAISED_HINT_TEXT_COLOR,
  STATE,
  SURFACE,
  TEXT,
} from '../ui-tokens';
import { OptionUI } from './OptionUI';
import { hideApp, invokeVSCode } from './electron-actions';
import { formatRelativeTime } from './format';
import { getHomeDir, shortenPath } from './home-dir';
import { THEME } from './styles';
import type { LiveReport, SwitcherMode } from './types';

/** Built once per render of SwitcherApp. */
export interface ProjectSelectContext {
  filterOptions: (
    candidate: {
      label: string;
      value: string;
      data: { everOpened: boolean; label: string; value: string };
    },
    input: string,
  ) => boolean;
  ref: MutableRefObject<any>;
  pathArray: ProjectOption[];
  inputValue: string;
  selectedOptions: any[];
  modeRef: MutableRefObject<SwitcherMode>;
  setMode: Dispatch<SetStateAction<SwitcherMode>>;
  fetchClaudeSessions: () => Promise<void>;
  setInputValue: Dispatch<SetStateAction<string>>;
  launchClaudeRef: MutableRefObject<
    'external' | 'codev' | 'external-pick' | null
  >;
  paletteOpenRef: MutableRefObject<boolean>;
  openPalette: (query: string) => void;
  openAccountPickerForLaunch: (projectPath: string) => Promise<void>;
  optionPress: MutableRefObject<boolean>;
  isMultiAccountUI: boolean;
  onDeleteClick: (data: {
    everOpened: boolean;
    label: string;
    value: string;
  }) => Promise<void>;
  projectBranches: Record<string, string>;
  activeIDEFolders: Set<string>;
  projectLiveCounts: Record<string, number>;
  liveReport: LiveReport | null;
}

/** Everything ProjectSelect reads, in one object. */
export interface ProjectSelectProps {
  projectSelectContext: ProjectSelectContext;
}

/** The list is always open; the select only does the filtering and the keys. */
export const ProjectSelect = (props: ProjectSelectProps) => {
  const { projectSelectContext } = props;
  const {
    filterOptions,
    ref,
    pathArray,
    inputValue,
    selectedOptions,
    modeRef,
    setMode,
    fetchClaudeSessions,
    setInputValue,
    launchClaudeRef,
    paletteOpenRef,
    openPalette,
    openAccountPickerForLaunch,
    optionPress,
    isMultiAccountUI,
    onDeleteClick,
    projectBranches,
    activeIDEFolders,
    projectLiveCounts,
    liveReport,
  } = projectSelectContext;

  // The project that was highlighted when the box, empty, lost the focus: the
  // highlight stays there when the window comes back (#108). null: the next
  // focus goes to the first row, as when the tab opens.
  const [kept, setKept] = useState<string | null>(null);
  const highlighted = (): string | null =>
    ref.current?.state.focusedOption?.value ?? null;
  // The list is read again at each return. A project opened since has moved to
  // its top, which is out of sight when the list was scrolled down.
  useLayoutEffect(() => {
    if (kept && highlighted() === kept) {
      ref.current.focusedOptionRef?.scrollIntoView({ block: 'nearest' });
    }
  }, [pathArray]);

  return (
    <Select
      filterOption={filterOptions}
      ref={ref}
      noOptionsMessage={() => {
        if (pathArray.length > 0) {
          return 'No project matches — try fewer letters';
        }
        return '📂 No projects yet — choose a Working Dir or an IDE in Settings → General';
      }}
      menuIsOpen={true}
      autoFocus={true}
      maxMenuHeight={500}
      inputValue={inputValue}
      value={selectedOptions}
      // To react-select, opening the menu means highlighting the first row.
      openMenuOnFocus={!kept}
      openMenuOnClick={false}
      placeholder="Search projects..."
      classNamePrefix="codev-select"
      onKeyDown={(evt) => {
        if (evt.key === 'Tab') {
          evt.preventDefault();
          evt.stopPropagation();
          modeRef.current = 'sessions';
          setMode('sessions');
          fetchClaudeSessions();
          return;
        }
        // here first, then handleKeyDown
        if (evt.key == 'Escape') {
          // this will prevent "handleKeyDown"
          evt.stopPropagation();
          // it will prevent esc to empty input but still pass to handleKeyDown
          evt.preventDefault();

          if (inputValue) {
            setInputValue('');
          } else {
            // hide this app
            hideApp();
          }
        }
        // Cmd+Enter or Shift+Enter: launch new Claude session
        // Set flag so onChange knows to launch instead of opening IDE
        // Clear on every keypress to prevent stale ref if onChange didn't fire
        launchClaudeRef.current = null;
        if (evt.key === 'Enter' && (evt.metaKey || evt.shiftKey)) {
          // ⌥⌘+Enter: choose the account first (multi-account, 2c-lite)
          launchClaudeRef.current =
            evt.metaKey && evt.altKey
              ? 'external-pick'
              : evt.shiftKey
                ? 'codev'
                : 'external';
        }
      }}
      onInputChange={(evt, meta) => {
        // Opening the palette unmounts this box; its blur must not wipe
        // the text that Esc in the palette comes back to.
        if (paletteOpenRef.current) return;
        // Leaving empties the box. Where that ends a search, the list is
        // another one, and starts at its first row.
        if (meta?.action === 'input-blur') {
          setKept(inputValue ? null : highlighted());
        }
        if (meta?.action === 'input-change') {
          // A search starts at its first match, not at a row kept from before.
          if (kept && highlighted() === kept) ref.current.focusOption('first');
          setKept(null);
          const change = interpretSearchBox(inputValue, evt);
          if (change.kind === 'command') {
            openPalette(change.query);
            return;
          }
          setInputValue(change.value);
          return;
        }
        setInputValue(evt);
      }}
      onChange={(evt: any) => {
        const launchMode = launchClaudeRef.current;
        launchClaudeRef.current = null;
        if (launchMode === 'codev') {
          window.electronAPI.launchNewClaudeSessionInCodev(evt.value);
        } else if (launchMode === 'external-pick') {
          openAccountPickerForLaunch(evt.value);
        } else if (launchMode === 'external') {
          window.electronAPI.launchNewClaudeSession(evt.value);
        } else {
          invokeVSCode(evt.value, optionPress.current);
        }
        /** in this case, when invokeVSCode triggers this ui to be hided,
         * there will no keyup event triggered to reset optionPress.current,
         * so we reset here */
        optionPress.current = false;
      }}
      // Custom components
      components={{
        // Hide react-select's default vertical separator ("|" that looks
        // like a stray cursor before the hint text).
        IndicatorSeparator: () => null,
        DropdownIndicator: () => (
          <div
            // A JSX attribute string does not read \u escapes: this tip used
            // to show a literal "\u2325\u2318". A JS string in braces does.
            data-tip={isMultiAccountUI ? '\u2325\u2318\u21a9 chooses the account first' : 'Start a new Claude session in this project'}
            // Inside the #2d2d2d search field: the raised-surface hint grey.
            style={{ fontSize: FONT.sm, color: RAISED_HINT_TEXT_COLOR, paddingRight: '8px', whiteSpace: 'nowrap' }}
          >
            {isMultiAccountUI ? '\u2318\u21a9 new Claude \u00b7 \u2325\u2318\u21a9 pick account' : '\u2318\u21a9 new Claude'}
          </div>
        ),
        Option: (props) => OptionUI(props, onDeleteClick, (path: string) => {
          window.electronAPI.launchNewClaudeSession(path);
        }),
      }}
      formatOptionLabel={(
        { value, label, everOpened }: { value: string; label: string; everOpened: boolean },
        { inputValue: searchInput }: { inputValue: string },
      ) => {
        const home = getHomeDir();
        const homePrefix = home ? home + '/' : '';
        // Normalize search words: replace home dir prefix with ~/, strip trailing /
        const searchWords = (searchInput ?? '')
          .split(' ')
          .filter((sub: string) => sub)
          .map((w: string) => home && w === home ? '~' : homePrefix && w.startsWith(homePrefix) ? '~/' + w.slice(homePrefix.length) : w)
          .map((w: string) => w.endsWith('/') ? w.slice(0, -1) : w)
          .filter((w: string) => w);
        // Split path tokens into individual segments for highlighting both name and path columns.
        // E.g. "~/git/fred-ff-test-token" → ['~', 'git', 'fred-ff-test-token', '~/git/fred-ff-test-token']
        // Both Highlighters get all segments, so each column highlights whatever matches.
        const allSegments = searchWords.flatMap((w: string) =>
          w.includes('/') ? [...w.split('/').filter(Boolean), w] : [w]
        );
        // Deduplicate
        const highlightWords = [...new Set(allSegments)];
        const pathPart = shortenPath(label?.slice(0, label.lastIndexOf('/')));
        let name = label?.slice(label.lastIndexOf('/') + 1);
        name = name?.replace(/\.code-workspace/, ' (Workspace)');
        const branch = projectBranches[value];
        const folderName = value?.split('/').pop() || '';
        const isActiveInIDE = activeIDEFolders.has(folderName);
        const liveCount = projectLiveCounts[value] ?? 0;

        const nameStyle: any = {
          fontSize: FONT.lg,
          paddingRight: '6px',
          flexShrink: 0,
          // A folder never opened in the IDE is the quieter grey, not
          // green: green means "running" everywhere else in the app.
          color: everOpened ? THEME.text.primary : TEXT.secondary,
          fontWeight: everOpened ? '500' : 'normal',
        };

        return (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              padding: '2px 0',
              width: '100%',
              height: '30px',
            }}
          >
            <div style={{ width: '14px', marginRight: '4px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {isActiveInIDE && (
                <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: STATE.lineage.text, display: 'inline-block' }} />
              )}
            </div>
            <div style={nameStyle}>
              <Highlighter
                searchWords={highlightWords}
                autoEscape
                textToHighlight={name}
                highlightStyle={{
                  backgroundColor: 'rgba(0, 188, 212, 0.2)',
                  color: TEXT.bright,
                  padding: '0 2px',
                  borderRadius: RADIUS.mark,
                }}
              />
            </div>
            {liveCount > 0 && (
              <span
                data-tip={`${liveCount} Claude Code session${liveCount > 1 ? 's' : ''} running in this folder${liveReport ? ` · as of ${formatRelativeTime(liveReport.measuredAt)}, when the Sessions tab last loaded` : ''}`}
                style={{ color: STATE.live.text, fontSize: FONT.sm, flexShrink: 0, paddingRight: '8px' }}
              >
                ● {liveCount}
              </span>
            )}
            {branch && (
              <span style={{ color: TEXT.hint, fontSize: FONT.heading, fontStyle: 'italic', flexShrink: 0, paddingRight: '10px' }}>
                [<Highlighter
                  searchWords={searchWords}
                  autoEscape
                  textToHighlight={branch}
                  highlightStyle={{
                    backgroundColor: 'rgba(200, 200, 200, 0.15)',
                    color: TEXT.muted,
                    padding: '0 2px',
                    borderRadius: RADIUS.mark,
                  }}
                />]
              </span>
            )}
            <div style={{
              fontSize: FONT.heading,
              color: THEME.text.secondary,
              flex: 1,
              textOverflow: 'ellipsis',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textAlign: 'right',
            }}>
              <Highlighter
                searchWords={highlightWords}
                autoEscape
                textToHighlight={pathPart}
                highlightStyle={{
                  backgroundColor: 'rgba(0, 188, 212, 0.1)',
                  color: TEXT.body,
                  padding: '0 2px',
                  borderRadius: RADIUS.mark,
                }}
              />
            </div>
          </div>
        );
      }}
      options={pathArray}
      styles={{
        control: (base) => ({
          ...base,
          backgroundColor: SURFACE.field,
          borderColor: LINE.default,
          borderRadius: RADIUS.control,
          boxShadow: 'none',
          '&:hover': {
            borderColor: THEME.primary,
          },
          padding: '4px',
          margin: '10px 15px',
        }),
        input: (base) => ({
          ...base,
          color: THEME.text.primary,
          fontSize: FONT.lg,
        }),
        // react-select's own grey is 3.5:1 on the field; same as Sessions.
        placeholder: (base) => ({
          ...base,
          color: TEXT.raisedHint,
        }),
        menu: (base) => ({
          ...base,
          backgroundColor: 'transparent',
          boxShadow: 'none',
          margin: '0',
        }),
        menuList: (base) => ({
          ...base,
          backgroundColor: 'transparent',
          padding: '0 6px',
          margin: '0 6px',
          // Grows with the window now that normal mode is resizable (#148);
          // the old fixed 480px left a scrollbar floating mid-window.
          maxHeight: 'calc(100vh - 120px)',
          overflowX: 'hidden',
          // The row width does not jump when the list grows a scrollbar.
          scrollbarGutter: 'stable',
        }),
        option: (base) => ({
          ...base,
          backgroundColor: 'transparent',
          cursor: 'pointer',
          padding: 0,
          margin: 0,
          height: '34px', // Increased height for better readability
        }),
        noOptionsMessage: (base) => ({
          ...base,
          color: THEME.text.secondary,
          textAlign: 'center',
          padding: '20px 0',
        }),
      }}
    />
  );
};

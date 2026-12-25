/**
 * The command palette: the search box in command mode.
 *
 * Shown in place of the Projects / Sessions search box and list while open.
 * Typing `>` as the first character of either search box opens it (the `>`
 * stays in the box, as in VS Code); so do ⌘K in the window and the global
 * ⌃⌘K. The commands, their ranking and their `when` rules are in
 * commands.ts; this file is only the input, the list and the keys:
 *
 *   ↑↓ move · Tab complete (or go to the next argument) · ↩ run
 *   Esc: back one step, then back to search · ⌫ on the `>`: back to search
 *
 * A command with arguments ("New session in › <project> with › <terminal>")
 * becomes a series of steps in the same box. A command with `confirm` asks
 * once more. The last row, "Run in Term tab: <text>", is never what ↩ runs
 * for ordinary words; `>$ <command>` makes it the first row.
 */

import {
  Fragment,
  RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { countUse } from './count-use';
import {
  ArgChoice,
  COMMANDS,
  CommandActions,
  CommandDef,
  CommandState,
  RankedCommand,
  defaultSelection,
  rankChoices,
  rankCommands,
  termCommandOf,
} from './commands';
import { ACCENT, FONT, LINE, RADIUS, STATE, SURFACE, TEXT } from './ui-tokens';

type Step =
  | { kind: 'command' }
  | {
      kind: 'arg';
      def: CommandDef;
      title: string;
      argIndex: number;
      chosen: ArgChoice[];
      commandQuery: string;
    }
  | {
      kind: 'confirm';
      def: CommandDef;
      title: string;
      text: string;
      commandQuery: string;
    };

type Row =
  | { kind: 'cmd'; cmd: RankedCommand }
  | { kind: 'term'; text: string; explicit: boolean }
  | { kind: 'choice'; choice: ArgChoice & { indices: number[] } };

export interface CommandPaletteProps {
  initialQuery: string;
  state: CommandState;
  actions: CommandActions;
  mru: string[];
  /** A registry command ran (for the recently-used list). */
  onRan: (id: string) => void;
  /**
   * Leave command mode. `search`: text for the search box (the `>` was
   * deleted from a non-empty query); undefined restores what it held.
   */
  onClose: (search?: string) => void;
  inputRef: RefObject<HTMLInputElement>;
}

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const TERM_COLOR = STATE.pin.text;

const Highlighted = ({
  text,
  indices,
  color,
}: {
  text: string;
  indices: number[];
  color: string;
}) => {
  if (indices.length === 0) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {Array.from(text).map((ch, i) =>
        set.has(i) ? (
          <span key={i} style={{ color, fontWeight: 600 }}>
            {ch}
          </span>
        ) : (
          <Fragment key={i}>{ch}</Fragment>
        ),
      )}
    </>
  );
};

/** IME composition (CJK input): the keys belong to the input method. */
const composing = (e: React.KeyboardEvent) =>
  (e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229;

export const CommandPalette = ({
  initialQuery,
  state,
  actions,
  mru,
  onRan,
  onClose,
  inputRef,
}: CommandPaletteProps) => {
  const [step, setStep] = useState<Step>({ kind: 'command' });
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const rows: Row[] = useMemo(() => {
    if (step.kind === 'confirm') return [];
    if (step.kind === 'arg') {
      const spec = step.def.args![step.argIndex];
      return rankChoices(spec.choices(state), query).map((choice) => ({
        kind: 'choice',
        choice,
      }));
    }
    const term = termCommandOf(query);
    if (term?.explicit)
      return [{ kind: 'term', text: term.text, explicit: true }];
    const cmds: Row[] = rankCommands(COMMANDS, state, query, mru).map(
      (cmd) => ({ kind: 'cmd', cmd }),
    );
    return term
      ? [...cmds, { kind: 'term', text: term.text, explicit: false }]
      : cmds;
  }, [step, query, state, mru]);

  // A new query or step starts at the default row.
  useEffect(() => {
    if (step.kind === 'command') {
      const term = termCommandOf(query);
      const commandCount = rows.filter((r) => r.kind === 'cmd').length;
      setIndex(defaultSelection(commandCount, term));
    } else {
      setIndex(rows.length > 0 ? 0 : -1);
    }
    setNotice(null);
    // Rows follow from step and query; re-running on `rows` would reset the
    // selection whenever the state snapshot changes under the user.
  }, [step, query]);

  useEffect(() => {
    if (index < 0) return;
    listRef.current
      ?.querySelector(`[data-palette-row="${index}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const backToCommands = (commandQuery: string) => {
    setStep({ kind: 'command' });
    setQuery(commandQuery);
  };

  /** Close, then run: the search box is back before the action moves focus. */
  const finish = (run: () => void, id?: string) => {
    onClose();
    setTimeout(() => {
      if (id) onRan(id);
      countUse('palette.command');
      run();
    }, 0);
  };

  const runDef = (def: CommandDef, chosen: string[]) =>
    finish(() => def.run({ state, actions }, chosen), def.id);

  const startArgs = (def: CommandDef, title: string) =>
    setStep({
      kind: 'arg',
      def,
      title,
      argIndex: 0,
      chosen: [],
      commandQuery: query,
    });

  const chooseCommand = (cmd: RankedCommand) => {
    if (cmd.disabledReason) {
      setNotice(cmd.disabledReason);
      return;
    }
    if (cmd.def.args?.length) {
      startArgs(cmd.def, cmd.title);
      setQuery('');
      return;
    }
    const confirmText = cmd.def.confirm?.(state);
    if (confirmText) {
      setStep({
        kind: 'confirm',
        def: cmd.def,
        title: cmd.title,
        text: confirmText,
        commandQuery: query,
      });
      return;
    }
    runDef(cmd.def, []);
  };

  const activate = (row: Row | undefined, how: 'enter' | 'tab') => {
    if (step.kind === 'confirm') {
      if (how === 'enter') runDef(step.def, []);
      return;
    }
    if (!row) {
      if (how === 'enter') {
        setNotice(
          step.kind === 'arg'
            ? 'Nothing matches — fewer letters, or Esc to go back'
            : termCommandOf(query)
              ? 'No command matches — ↓ picks “Run in Term tab”, or start with $'
              : 'No command matches',
        );
      }
      return;
    }
    if (row.kind === 'term') {
      if (how === 'tab') {
        setQuery(`$ ${row.text}`);
        return;
      }
      const text = row.text;
      finish(() => actions.runInTerm(text));
      return;
    }
    if (row.kind === 'cmd') {
      if (how === 'tab') {
        if (row.cmd.def.args?.length && !row.cmd.disabledReason) {
          startArgs(row.cmd.def, row.cmd.title);
          setQuery('');
        } else {
          setQuery(row.cmd.title);
        }
        return;
      }
      chooseCommand(row.cmd);
      return;
    }
    // An argument choice.
    if (step.kind !== 'arg') return;
    const chosen = [...step.chosen, row.choice];
    const specs = step.def.args!;
    const next = step.argIndex + 1;
    const hasNext = next < specs.length;
    // Tab moves on to the next argument; Enter does too unless that
    // argument is optional, in which case Enter runs with its default.
    if (hasNext && (how === 'tab' || !specs[next].optional)) {
      setStep({ ...step, argIndex: next, chosen });
      setQuery('');
      return;
    }
    if (how === 'tab') {
      setQuery(row.choice.label);
      return;
    }
    runDef(
      step.def,
      chosen.map((c) => c.value),
    );
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length === 0) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setIndex((i) =>
        i < 0
          ? delta > 0
            ? 0
            : rows.length - 1
          : (i + delta + rows.length) % rows.length,
      );
      setNotice(null);
      return;
    }
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Never the app's Projects ↔ Sessions toggle while typing a command.
      e.preventDefault();
      e.stopPropagation();
      if (!e.shiftKey) activate(rows[index], 'tab');
      return;
    }
    if (
      e.key === 'Enter' &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      e.preventDefault();
      activate(rows[index], 'enter');
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (step.kind === 'command') onClose();
      else backToCommands(step.commandQuery);
      return;
    }
    if (e.key === 'Backspace' && query === '' && step.kind !== 'command') {
      e.preventDefault();
      if (step.kind === 'arg' && step.argIndex > 0) {
        setStep({
          ...step,
          argIndex: step.argIndex - 1,
          chosen: step.chosen.slice(0, -1),
        });
      } else {
        backToCommands(step.commandQuery);
      }
    }
  };

  const onChange = (value: string) => {
    if (step.kind === 'command') {
      // The `>` is part of the box, as in VS Code: deleting it leaves.
      if (!value.startsWith('>')) {
        onClose(value.trim() ? value : undefined);
        return;
      }
      setQuery(value.slice(1));
      return;
    }
    if (step.kind === 'arg') setQuery(value);
  };

  const prompt =
    step.kind === 'arg'
      ? [
          step.def.args![0].prompt,
          ...step.chosen.map(
            (c, i) => `${c.label} ${step.def.args![i + 1]?.prompt ?? ''}`,
          ),
        ].join(' ')
      : step.kind === 'confirm'
        ? `${step.title} ›`
        : null;
  const spec = step.kind === 'arg' ? step.def.args![step.argIndex] : null;
  const contextLine =
    state.tab === 'sessions'
      ? state.selected
        ? `Selected: ${state.selected.title}`
        : 'No session selected — session commands need one (↑↓ in the list first)'
      : 'Projects tab — session commands work in the Sessions tab';

  return (
    <div
      data-command-palette
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          margin: '10px 15px 0',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flex: 1,
            backgroundColor: SURFACE.field,
            border: `1px solid ${ACCENT.base}`,
            borderRadius: RADIUS.control,
            padding: '0 12px',
            minWidth: 0,
          }}
        >
          {prompt && (
            <span
              style={{
                color: ACCENT.base,
                fontSize: FONT.heading,
                whiteSpace: 'nowrap',
                marginRight: '6px',
              }}
            >
              {prompt}
            </span>
          )}
          <input
            ref={inputRef}
            data-command-input
            aria-label="Command"
            autoFocus
            readOnly={step.kind === 'confirm'}
            value={
              step.kind === 'command'
                ? `>${query}`
                : step.kind === 'arg'
                  ? query
                  : ''
            }
            placeholder={spec?.placeholder ?? ''}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            style={{
              backgroundColor: 'transparent',
              border: 'none',
              padding: '10px 0',
              flex: 1,
              minWidth: 0,
              color: TEXT.primary,
              fontSize: FONT.lg,
              outline: 'none',
            }}
          />
        </div>
        <span style={{ color: TEXT.hint, fontSize: FONT.sm, whiteSpace: 'nowrap' }}>
          commands · Esc back to search
        </span>
      </div>
      <div
        style={{
          margin: '4px 15px 0',
          color: TEXT.raisedHint,
          fontSize: FONT.sm,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {contextLine}
      </div>
      {notice && (
        <div
          role="status"
          style={{ margin: '4px 15px 0', color: TERM_COLOR, fontSize: FONT.md }}
        >
          {notice}
        </div>
      )}
      {step.kind === 'confirm' && (
        <div
          role="alert"
          style={{ margin: '12px 15px', color: STATE.danger.text, fontSize: FONT.heading }}
        >
          {step.text}
        </div>
      )}
      <div
        ref={listRef}
        role="listbox"
        style={{
          flex: 1,
          overflowY: 'auto',
          overflowX: 'hidden',
          margin: '6px 8px 0',
          paddingBottom: '8px',
        }}
      >
        {step.kind === 'arg' && rows.length === 0 && (
          <div style={{ padding: '8px 10px', color: TEXT.raisedHint, fontSize: FONT.md }}>
            {spec && spec.choices(state).length === 0 && spec.empty
              ? spec.empty
              : 'Nothing matches'}
          </div>
        )}
        {step.kind === 'command' && rows.length === 0 && (
          <div style={{ padding: '8px 10px', color: TEXT.raisedHint, fontSize: FONT.md }}>
            No command matches
          </div>
        )}
        {rows.map((row, i) => {
          const active = i === index;
          const base: React.CSSProperties = {
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '6px 10px',
            borderRadius: RADIUS.control,
            cursor: 'pointer',
            backgroundColor: active ? SURFACE.cursor : 'transparent',
          };
          const common = {
            role: 'option',
            'aria-selected': active,
            'data-palette-row': i,
            onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
            onMouseMove: () => {
              if (index !== i) setIndex(i);
            },
            onClick: () => activate(row, 'enter'),
          };
          if (row.kind === 'term') {
            return (
              <div
                key={i}
                {...common}
                data-palette-term
                style={{
                  ...base,
                  borderTop: row.explicit ? 'none' : `1px solid ${SURFACE.hover}`,
                  marginTop: row.explicit ? 0 : '4px',
                }}
              >
                <span
                  style={{
                    color: TERM_COLOR,
                    fontSize: FONT.md,
                    whiteSpace: 'nowrap',
                  }}
                >
                  $ Run in Term tab:
                </span>
                <span
                  style={{
                    color: TERM_COLOR,
                    fontFamily: MONO,
                    fontSize: FONT.md,
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {row.text}
                </span>
                <span
                  style={{
                    color: TEXT.raisedHint,
                    fontSize: FONT.sm,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {row.explicit
                    ? 'shell command'
                    : 'shell command · start with $ to make it the default'}
                </span>
              </div>
            );
          }
          if (row.kind === 'choice') {
            return (
              <div key={i} {...common} style={base}>
                <span
                  style={{
                    color: TEXT.primary,
                    fontSize: FONT.heading,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Highlighted
                    text={row.choice.label}
                    indices={row.choice.indices}
                    color={ACCENT.base}
                  />
                </span>
                {row.choice.description && (
                  <span
                    style={{
                      color: TEXT.raisedHint,
                      fontSize: FONT.sm,
                      flex: 1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {row.choice.description}
                  </span>
                )}
              </div>
            );
          }
          const { cmd } = row;
          const disabled = !!cmd.disabledReason;
          return (
            <div
              key={i}
              {...common}
              aria-disabled={disabled}
              data-command-id={cmd.def.id}
              style={base}
            >
              <span
                style={{
                  color: disabled ? (active ? TEXT.secondary : TEXT.hint) : TEXT.primary,
                  fontSize: FONT.heading,
                  whiteSpace: 'nowrap',
                }}
              >
                <Highlighted
                  text={cmd.title}
                  indices={cmd.indices}
                  color={disabled ? TEXT.secondary : ACCENT.base}
                />
              </span>
              <span
                style={{
                  // Gold means pinned; a reason reads by being the brighter grey.
                  color: disabled ? TEXT.secondary : TEXT.raisedHint,
                  fontSize: FONT.sm,
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {disabled ? cmd.disabledReason : cmd.description}
              </span>
              {cmd.def.shortcut && (
                <span
                  style={{
                    color: TEXT.muted,
                    fontSize: FONT.sm,
                    border: `1px solid ${LINE.default}`,
                    borderRadius: RADIUS.chip,
                    padding: '0 5px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {cmd.def.shortcut}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div
        style={{
          padding: '4px 15px 8px',
          color: TEXT.hint,
          fontSize: FONT.sm,
          borderTop: `1px solid ${LINE.subtle}`,
        }}
      >
        ↑↓ move · Tab complete · ↩ run · Esc{' '}
        {step.kind === 'command' ? 'back to search' : 'back'} ·{' '}
        <span style={{ fontFamily: MONO }}>&gt;$ cmd</span> runs in the Term tab
        · <span style={{ fontFamily: MONO }}>\&gt;</span> searches for a literal
        &gt;
      </div>
    </div>
  );
};

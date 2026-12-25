/**
 * The search-syntax and row-key sheet under the Sessions search box (the ?
 * chip).
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 3). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { Fragment } from 'react';
import { FONT, LINE, RADIUS, TEXT } from '../ui-tokens';
import { THEME } from './styles';

/** What SearchHelp reads from one render of SwitcherApp. */
export interface SearchHelpProps {
  commandPaletteShortcut: string;
}

/** Rendered only while the ? chip is on. */
export const SearchHelp = (props: SearchHelpProps) => {
  const { commandPaletteShortcut } = props;

  return (
    // A two-column table, "type" and "finds" (review P8): it was
    // seven lines of monospace that wrapped mid-sentence. What to
    // type stays monospace; what it does is in the UI font.
    <div
      style={{
        margin: '4px 15px 0',
        padding: '6px 8px',
        border: `1px solid ${LINE.default}`,
        borderRadius: RADIUS.control,
        color: THEME.text.secondary,
        fontSize: FONT.sm,
        lineHeight: '16px',
        display: 'grid',
        gridTemplateColumns: 'fit-content(45%) 1fr',
        columnGap: '14px',
        rowGap: '1px',
      }}
    >
      {(
        [
          [['title:x', 'branch:x', 'msg:x', 'project:x', 'account:x', 'recap:x', 'group:x'], 'x in that field only'],
          [['"two words"'], 'the words together, in that order'],
          null,
          [['has:pr|title|branch|recap'], 'sessions that have one'],
          [['is:live|pinned'], 'running now / pinned'],
          [['is:codex'], 'Codex sessions, every Codex account'],
          [['is:waiting|working|idle'], 'running and waiting for you / mid-turn / at rest'],
          [['after:7d|2026-09-01|today', 'before:…'], 'by last activity'],
          null,
          [
            ['#147', 'pr:147', 'owner/repo#147', '…/pull/147', '…/issues/147'],
            'a pull request or issue, also in what Claude said; any spelling finds the others. #N is broad; pr:N and a repo are strict',
          ],
          null,
          [['bare words'], 'everything; every term must hold; a session id by prefix (4+ hex)'],
          [
            ['text:x', 'text:"two words"'],
            'full text: everything you and Claude said, in any language, best match first; other terms still filter',
          ],
          [
            ['link:<pasted link>', 'link:slack', 'link:owner/repo#12'],
            'a link anywhere in the transcript, tool calls and results too; a pasted Slack or GitHub link finds its thread or PR exactly',
          ],
          null,
          [['>'], `first character: commands (or ⌘K; ${commandPaletteShortcut || '⌃⌘K'} anywhere). Tab completes, ↩ runs, Esc returns`],
          [['>$ git status'], 'runs a shell command in the Term tab'],
          [['\\>'], 'searches for a literal >'],
        ] as ([string[], string] | null)[]
      ).map((row, i) =>
        row === null ? (
          <div key={i} style={{ gridColumn: '1 / -1', borderTop: `1px solid ${LINE.subtle}`, margin: '3px 0' }} />
        ) : (
          <Fragment key={i}>
            <span style={{ color: TEXT.primary, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
              {row[0].map((t, j) => (
                <Fragment key={t}>
                  {j > 0 && ' '}
                  <span style={{ whiteSpace: 'nowrap' }}>{t}</span>
                </Fragment>
              ))}
            </span>
            <span>{row[1]}</span>
          </Fragment>
        ),
      )}
      {/* The selected-row keys added after the query language had no
          place on screen but a row's tooltip; this sheet is where a
          user already looks for "what can I type". Settings →
          Shortcuts has the full table. */}
      <div style={{ gridColumn: '1 / -1', borderTop: `1px solid ${LINE.subtle}`, marginTop: '2px', paddingTop: '4px' }}>
        keys on the selected row:{' '}
        {[
          ['↩', 'open'],
          ['⌘↩', 'Desktop session: resume in a terminal'],
          ['⌘O', 'conversation'],
          ['r', 'reply here (empty search, row picked with ↑↓)'],
          ['⌥R', 'reply here, also while searching or filtering'],
          ['d', 'in “Waiting for you”: put the question away (row picked with ↑↓)'],
          ['a', 'in “Waiting for you”: answer one at a time, from this row on'],
          ['⌘I', 'details (Space marks lines, Enter copies them, ⌘A copies all)'],
          ['⌘→', 'details under the row'],
          ['⌥X', 'reply to several: tick it; in a saved list: tick it for ▶ open'],
          ['⌘D', 'pin'],
          ['⌘G', 'pin to group / move'],
          ['⇧⌘D', 'hide'],
          ['⇧⌘C', 'copy reference'],
          ['right-click', 'copy menu'],
        ].map(([k, what], i) => (
          <Fragment key={k}>
            {i > 0 && ' · '}
            <span style={{ color: TEXT.primary, whiteSpace: 'nowrap' }}>{k}</span> {what}
          </Fragment>
        ))}
        {' '}— every key: Settings → Shortcuts
      </div>
    </div>
  );
};

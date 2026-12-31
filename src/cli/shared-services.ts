/**
 * Programs that serve whoever connects to them. The session that happened to
 * start one first is still in its environment, or even above it, and says
 * nothing about whose work it does: so it belongs to no session, with all it
 * runs, and a pause never stops it (docs/session-load-design.md § 2). Pure.
 *
 * THE list: nothing else in CodeV decides what is a shared service. An entry
 * needs a look at the real program first, since each shows itself in its own
 * way. A program that only outlived what started it (a browser, a test
 * worker) is not one.
 */
import { isClaudeCommand } from './claude-command';

export interface SharedService {
  /** As it is shown: "in tmux: vitest …". */
  name: string;
  /** Who else would stand still. */
  why: string;
  /** By `ps`'s `comm`, which every listing has. */
  comm: (comm: string) => boolean;
  /** When `comm` can be another program too: by the whole command line, without `comm`. */
  words?: RegExp;
  /** Only when what started it has ended: below a session it is that session's own run. */
  alone?: true;
}

export const SHARED_SERVICES: readonly SharedService[] = [
  {
    name: 'Claude Code’s background service',
    why: 'one process runs the background sessions of an account',
    comm: isClaudeCommand,
    alone: true,
  },
  {
    // `codex app-server --listen unix:// …`. One on stdio serves only the program that started it.
    name: 'Codex’s background service',
    why: 'one per Codex account: every Codex window and thread of it, with their commands',
    comm: (comm) => /(^|\/)codex$/.test(comm),
    words:
      /^(\s+-\S+(\s+[^\s-]\S*)?)*\s+app-server\s(daemon\s|(.*\s)?--listen[\s=](unix|ws):)/,
  },
  {
    // `node …/scripts/app-server-broker.mjs serve --endpoint … --cwd …`
    name: 'the Codex plugin',
    why: 'one per folder and Codex account: every Claude session there uses the one that runs already',
    comm: (comm) => /(^|\/)(node|bun)$/.test(comm),
    words: /^\s+(\S.*)?\/app-server-broker\.mjs\s+serve(\s|$)/,
  },
  ...(
    [
      ['tmux', /(^|\/)tmux(:|\s|$)/],
      ['screen', /(^|\/)(screen|SCREEN)(:|\s|$)/],
      ['zellij', /(^|\/)zellij(:|\s|$)/],
    ] as const
  ).map(([name, is]) => ({
    name,
    why: "the person's own windows can be in it",
    comm: (comm: string) => is.test(comm),
  })),
  {
    // Installed below ~/Library/Application Support, so it does not count as an installed app.
    name: 'the Rex server',
    why: 'the tabs of every Rex window run in it',
    comm: (comm) => /\/Rex Server\.app\//.test(comm),
  },
];

type Listed = { ppid: number; comm: string };

const fits = (s: SharedService, p: Listed): boolean =>
  s.comm(p.comm) && (!s.alone || p.ppid === 1);

/** Its name, when the listing alone tells that it is one; else null. */
export const serviceByName = (p: Listed): string | null =>
  SHARED_SERVICES.find((s) => !s.words && fits(s, p))?.name ?? null;

/** Can be one: its command line has to be asked. */
export const mayBeService = (p: Listed): boolean =>
  SHARED_SERVICES.some((s) => s.words && fits(s, p));

/** The same by `command`, the command line alone (`ps -ww -o command=`). */
export const serviceByCommand = (p: Listed, command: string): string | null => {
  // What a path has in front of its name can hold a space.
  const words = command.startsWith(p.comm)
    ? command.slice(p.comm.length)
    : command.replace(/^\S+/, '');
  return (
    SHARED_SERVICES.find((s) => s.words && fits(s, p) && s.words.test(words))
      ?.name ?? null
  );
};

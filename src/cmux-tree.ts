/**
 * Parse `cmux tree --all` text output into workspaces and their surfaces.
 * Shared by the session switcher (claude-session-utility.ts) and reply
 * delivery (session-reply.ts), which both pick a surface by its tty.
 *
 * A surface line looks like
 *   `│   └── surface surface:3 [terminal] "<title>" tty=/dev/ttys012 [selected] ◀ active`
 * and the title is set by whatever runs in the terminal (an OSC escape), so
 * it is attacker-controlled text. Two rules keep it from being read as a
 * field:
 *
 * - A line's KIND and ID come from its start only: after the box-drawing
 *   prefix, the first word must be `window`, `workspace`, `pane` or
 *   `surface`, followed by its id. A title containing "workspace
 *   workspace:9" cannot switch the current workspace.
 * - The `tty=` field is read only from the text after the LAST double quote
 *   on the line, which is the title's closing quote. Whatever the title
 *   contains — quotes, `tty=`, markers — comes before that quote. A surface
 *   without a real tty field therefore has none, even when its title says
 *   `tty=/dev/ttys005`.
 *
 * Pure.
 */

export interface CmuxSurface {
  surfaceId: string;
  /** The quoted title, '' when the line has none. Display/matching only — never a field. */
  title: string;
  /** As printed (`ttys012` or `/dev/ttys012`), '' when the surface has no tty field. */
  tty: string;
}

export interface CmuxWorkspace {
  wsId: string;
  surfaces: CmuxSurface[];
}

/** Where a surface is, in the ids the cmux CLI takes. */
export interface CmuxPlace {
  workspace: string;
  surface: string;
}

const NODE_RE = /^[\s│├└─┬┼┤┐┘┌]*(window|workspace|pane|surface) ((?:window|workspace|pane|surface):\d+)(.*)$/;

/** The tty field of one surface line's tail (the text after its id). */
const fieldsOf = (rest: string): { title: string; tty: string } => {
  const last = rest.lastIndexOf('"');
  const first = rest.indexOf('"');
  const title = first >= 0 && last > first ? rest.slice(first + 1, last) : '';
  // No quote at all: no title, so the whole tail is fields.
  const fields = last >= 0 ? rest.slice(last + 1) : rest;
  const m = fields.match(/(?:^|\s)tty=(\S+)/);
  return { title, tty: m ? m[1] : '' };
};

export const parseCmuxTree = (text: string): CmuxWorkspace[] => {
  const out: CmuxWorkspace[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(NODE_RE);
    if (!m) continue;
    const [, kind, id, rest] = m;
    // The id must be of the node's own kind (`surface surface:3`).
    if (!id.startsWith(`${kind}:`)) continue;
    // No program runs in these, whatever their title says.
    if (kind === 'surface' && /^\s*\[(browser|markdown)\]/.test(rest)) continue;
    if (kind === 'workspace') {
      out.push({ wsId: id, surfaces: [] });
    } else if (kind === 'surface' && out.length > 0) {
      out[out.length - 1].surfaces.push({ surfaceId: id, ...fieldsOf(rest) });
    }
  }
  return out;
};

/** `ttys012` and `/dev/ttys012` → `/dev/ttys012`. */
const devTty = (tty: string): string => (tty.startsWith('/dev/') ? tty : `/dev/${tty}`);

/** The surface whose tty is exactly `tty`, or null. */
export const findCmuxSurfaceByTty = (
  tree: string,
  tty: string,
): CmuxPlace | null => {
  const want = devTty(tty);
  for (const ws of parseCmuxTree(tree)) {
    for (const s of ws.surfaces) {
      if (s.tty && devTty(s.tty) === want) return { workspace: ws.wsId, surface: s.surfaceId };
    }
  }
  return null;
};

/**
 * The one sign Claude Code puts in front of its title: a star, or a frame of
 * its spinner (a circle, braille dots). Any other sign is part of a title:
 * `# api` is not `api`.
 */
const CLAUDE_SIGN = /^[\u2722-\u273D\u25D0-\u25D3\u2800-\u28FF]\uFE0F?\s+/u;

/** A tab's title is `title`, or that after Claude Code's sign (`✳ api`). */
const isTitled = (tabTitle: string, title: string): boolean =>
  tabTitle === title || tabTitle.replace(CLAUDE_SIGN, '') === title;

/**
 * The surface a running session is in, or null: then nothing is known, and a
 * guess would show some other session.
 *
 * - The tty of its process decides (`tty`, null when it is not known).
 * - cmux knows a surface's tty only once its shell integration has reported it
 *   (zsh and bash, cmux 0.63 and later). So a surface without one can be the
 *   session's: its title then has to be exactly the session's, `api` and not
 *   `api tests`, and only one surface may have it. A surface with another tty
 *   is never it.
 * - When `tty` is not known, a surface that has one may be the session's or
 *   not. It is never taken, but it counts: next to it, one without a tty and
 *   with the same title is not the only one.
 */
export const findSessionSurface = (
  tree: string,
  tty: string | null,
  title: string | undefined,
): (CmuxPlace & { by: 'tty' | 'title' }) | null => {
  const at = tty ? findCmuxSurfaceByTty(tree, tty) : null;
  if (at) return { ...at, by: 'tty' };
  const wanted = title?.trim();
  if (!wanted) return null;
  const titled = parseCmuxTree(tree).flatMap((ws) =>
    ws.surfaces
      .filter((s) => !(tty && s.tty) && isTitled(s.title, wanted))
      .map((s) => ({ workspace: ws.wsId, surface: s.surfaceId, tty: s.tty })),
  );
  if (titled.length !== 1 || titled[0].tty) return null;
  const { workspace, surface } = titled[0];
  return { workspace, surface, by: 'title' };
};

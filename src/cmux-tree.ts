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
): { workspace: string; surface: string } | null => {
  const want = devTty(tty);
  for (const ws of parseCmuxTree(tree)) {
    for (const s of ws.surfaces) {
      if (s.tty && devTty(s.tty) === want) return { workspace: ws.wsId, surface: s.surfaceId };
    }
  }
  return null;
};

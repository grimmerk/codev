/**
 * POSIX single-quoting, in a module of its own with no imports so that
 * renderer code (background-session.ts, which switcher-ui.tsx imports) can
 * use it without webpack pulling in session-identity.ts and, through it,
 * Node built-ins such as child_process and os. session-identity.ts
 * re-exports it, so its callers are unchanged.
 */

/** POSIX single-quoting: safe for any byte, in every shell and terminal. */
export const shellQuote = (s: string): string =>
  `'${s.replace(/'/g, "'\\''")}'`;

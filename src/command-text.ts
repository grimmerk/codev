/** Text Claude Code does not read as a message. Pure, so that main and the renderer ask the same rule. */

/** `!` runs a shell command, `/` a slash command. */
export const isCommandText = (text: string): boolean => /^\s*[!/]/.test(text);

export const COMMAND_NOTE =
  'The text starts with "!" or "/", so Claude Code will run it as a shell command or a slash command, not read it as a message.';

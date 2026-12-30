/**
 * Does a command column of `ps` name Claude Code? Takes `comm` and `args`:
 * `claude`, its helpers' titles (`claude bg-spare`), and the program by its
 * path (`…/bin/claude`, `…/share/claude/versions/2.1.358`), in which a folder
 * can have a space (`Application Support`). Pure.
 *
 * The only definition. In a file of its own, without imports, because the
 * window uses it too; `session-self.ts` passes it on.
 */
export const isClaudeCommand = (command: string): boolean =>
  /^(?:\S*\/|\/(?:[^/]*[^\s/]\/)+)?(?:claude|share\/claude\/versions\/[^\s/]+)(?=\s|$)/.test(command);

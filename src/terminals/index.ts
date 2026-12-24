/** The terminals CodeV drives through their own command-line tool (driven-terminal.ts). */
import type { DrivenTerminal } from './driven-terminal';
import { rexTerminal } from './rex';

export const DRIVEN_TERMINALS: readonly DrivenTerminal[] = [rexTerminal];

export const drivenTerminal = (id: string | undefined): DrivenTerminal | undefined =>
  DRIVEN_TERMINALS.find((t) => t.id === id);

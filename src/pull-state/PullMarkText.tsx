/** The word after a PR number, inside its badge. */
import { FC } from 'react';

import { STATE, TEXT } from '../ui-tokens';
import type { PullMark } from './pull-mark';

const COLORS = { trouble: STATE.danger.text, good: STATE.live.text, quiet: TEXT.secondary } as const;

export const PullMarkText: FC<{ mark: PullMark | null }> = ({ mark }) => (mark ? <span data-pull-state style={{ color: COLORS[mark.tone] }}>{` ${mark.text}`}</span> : null);

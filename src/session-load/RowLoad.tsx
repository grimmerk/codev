/** `243% · 2.9 GB` on a live row, with its programs in the tooltip. */
import type { CSSProperties, FC } from 'react';

import type { SessionTreeLoad } from '../cli/session-load';
import { STATE } from '../ui-tokens';
import { isHeavy, percent, rowTip, size } from './load-view';

export const RowLoad: FC<{ load: SessionTreeLoad; uptime: string; style: CSSProperties }> = ({ load, uptime, style }) => (
  <span style={style} data-tip={rowTip(load)}>
    <span style={isHeavy(load) ? { color: STATE.warn.text } : undefined}>{percent(load.cpu)}</span>
    {` · ${size(load.rssKb)} · ${uptime}`}
  </span>
);

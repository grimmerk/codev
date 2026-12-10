/** What the band above the prompt shows. */
export type Band = {
  /** The one line drawn. */
  text: string;
  /** How many other sessions wait for the person; 0 draws the line dim. */
  waiting: number;
  /** True when `text` is a setup hint (CLI not found) rather than counts. */
  isHint: boolean;
};

declare module 'claude-code' {
  interface PluginState {
    // Shaped: a reload that changes Band's fields declines the old value.
    'codev-sessions': { band: Shaped<Band | null> };
  }
}

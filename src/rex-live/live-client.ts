/** The page's side of src/main/ipc/rex-live.ts: messages of a view go to that view. */
import type { LiveMessage } from './live-service';

const views = new Map<number, (messages: LiveMessage[]) => void>();
let listening = false;

/** A number no earlier page can have used: a late message of one must not land here. */
export const newViewId = (): number => Math.floor(Math.random() * 2 ** 40) + 1;

/** `on` gets what main sends for `view`, until the answer is called. */
export const followView = (view: number, on: (messages: LiveMessage[]) => void): (() => void) => {
  if (!listening) {
    listening = true;
    window.electronAPI.onRexLive((_event, id: number, messages: LiveMessage[]) => views.get(id)?.(messages));
  }
  views.set(view, on);
  return () => {
    views.delete(view);
    window.electronAPI.rexLiveClose(view);
  };
};

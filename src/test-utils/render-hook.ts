/**
 * Runs a React hook in Node, with the real react-dom and no browser DOM.
 *
 * The test component renders `null`, so react-dom creates no element: all it
 * needs is a container it can attach its root listeners to, and a `window`.
 * State updates, effects, cleanups and re-renders are React's own. (The
 * repository has no DOM library, and views of the app are checked in the
 * built app; this is for hooks that hold state or listeners.)
 *
 * Stub `window` before the first call (`vi.stubGlobal('window', …)`), with
 * whatever the hook reads from it.
 */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

export interface RenderedHook<P, R> {
  /** What the hook returned in each render, oldest first. */
  renders: R[];
  /** What it returned last. */
  readonly current: R;
  rerender: (props: P) => Promise<void>;
  /** Runs `fn`, then lets promises, state updates and effects settle. */
  run: (fn: () => unknown) => Promise<void>;
  unmount: () => Promise<void>;
}

/** What `createRoot` needs, for components that render no element. */
export const fakeContainer = (): Element => {
  const node: Record<string, unknown> = {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    textContent: '',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  node.ownerDocument = { ...node, nodeType: 9, nodeName: '#document' };
  return node as unknown as Element;
};

export const renderHook = async <P, R>(
  hook: (props: P) => R,
  props: P,
): Promise<RenderedHook<P, R>> => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  // react-dom looks for a focused iframe before each commit.
  const win = window as unknown as { HTMLIFrameElement?: unknown };
  win.HTMLIFrameElement ??= class {};
  const renders: R[] = [];
  const Probe = ({ value }: { value: P }): null => {
    renders.push(hook(value));
    return null;
  };
  const root = createRoot(fakeContainer());
  // Awaited here: what `act` returns is no real promise (its `then` gives
  // nothing back), so a caller could not chain on it.
  const settle = async (fn: () => unknown): Promise<void> => {
    await act(async () => {
      await fn();
    });
  };
  await settle(() => root.render(createElement(Probe, { value: props })));
  return {
    renders,
    get current() {
      return renders[renders.length - 1];
    },
    rerender: (next) =>
      settle(() => root.render(createElement(Probe, { value: next }))),
    run: (fn) => settle(fn),
    unmount: () => settle(() => root.unmount()),
  };
};

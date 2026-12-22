/**
 * Test helper: look inside what a hook-free component returns, without a DOM.
 * Vitest runs in Node, so a component is called as a function and its element
 * tree is searched for the handlers and text a test asks about.
 */
import { isValidElement, ReactElement, ReactNode } from 'react';

import { findElement, findElements } from '../test-utils/find-element';

type AnyElement = ReactElement<Record<string, any>>;

export { findElement as theElement };

/** Every element in `node`, parents before children. */
export const elementsOf = (node: ReactNode): AnyElement[] =>
  findElements(node, () => true);

/** The text a node renders: elements' own text, and what a Highlighter shows. */
export const textOf = (node: ReactNode): string => {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) {
    const { textToHighlight, children } = (node as AnyElement).props;
    return textToHighlight ?? textOf(children);
  }
  return typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : '';
};

/** An event with spies for what a handler may stop. */
export const fakeEvent = (over: Record<string, unknown> = {}) => {
  const calls: string[] = [];
  return {
    calls,
    preventDefault: () => calls.push('preventDefault'),
    stopPropagation: () => calls.push('stopPropagation'),
    ...over,
  };
};

/**
 * Test helper: look inside what a hook-free component returns, without a DOM.
 * Vitest runs in Node, so a component is called as a function and its element
 * tree is searched for the handlers and text a test asks about.
 */
import { isValidElement, ReactElement, ReactNode } from 'react';

type AnyElement = ReactElement<Record<string, any>>;

/** Every element in `node`, parents before children. */
export const elementsOf = (node: ReactNode): AnyElement[] => {
  if (Array.isArray(node)) return node.flatMap(elementsOf);
  if (!isValidElement(node)) return [];
  const el = node as AnyElement;
  return [el, ...elementsOf(el.props.children)];
};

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

/** The one element whose props match; throws when there is not exactly one. */
export const theElement = (
  node: ReactNode,
  what: (el: AnyElement) => boolean,
): AnyElement => {
  const hits = elementsOf(node).filter(what);
  if (hits.length !== 1)
    throw new Error(`${hits.length} elements match, not 1`);
  return hits[0];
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

/**
 * Finds elements in what a view without hooks returns when it is called as a
 * plain function (`ShortcutsTab(props)`): enough to run one of its handlers
 * in Node. Child components are not rendered, only host elements written in
 * the view itself are seen.
 */
import { isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';

export const findElements = (
  node: ReactNode,
  match: (el: ReactElement) => boolean,
): ReactElement[] => {
  if (Array.isArray(node)) return node.flatMap((n) => findElements(n, match));
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [
    ...(match(node) ? [node] : []),
    ...findElements(node.props.children, match),
  ];
};

/** The one element that matches; throws when there is none or more. */
export const findElement = (
  node: ReactNode,
  match: (el: ReactElement) => boolean,
): ReactElement => {
  const hits = findElements(node, match);
  if (hits.length !== 1) throw new Error(`${hits.length} elements match`);
  return hits[0];
};

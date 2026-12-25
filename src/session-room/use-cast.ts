/** Who is which animal, and in which order they sit: kept from render to render, the animals also from day to day. */
import { useLayoutEffect, useRef } from 'react';

import { LOOKS_KEY, LooksStore, readLooks, withLooks } from './looks';
import { chairOrder, RoomPerson } from './room-people';

const storedLooks = (): LooksStore => {
  try {
    return readLooks(window.localStorage.getItem(LOOKS_KEY));
  } catch {
    return readLooks(null);
  }
};
const storeLooks = (v: LooksStore): void => {
  try {
    window.localStorage.setItem(LOOKS_KEY, JSON.stringify(v));
  } catch {
    // Then the animals are dealt again next time.
  }
};

export const useCast = (people: readonly RoomPerson[]): { looks: LooksStore; seated: RoomPerson[] } => {
  // Worked out from the last commit's answer in every render, and kept once
  // this render is on screen.
  const looksRef = useRef<LooksStore | null>(null);
  looksRef.current ??= storedLooks();
  const looks = withLooks(looksRef.current, people.map((p) => p.row.sessionId), people.map((p) => p.account).filter(Boolean));
  const chairsRef = useRef<string[]>([]);
  const chairs = chairOrder(chairsRef.current, people);
  useLayoutEffect(() => {
    chairsRef.current = chairs;
    if (looks === looksRef.current) return;
    looksRef.current = looks;
    storeLooks(looks);
  });
  const byKey = new Map(people.map((p) => [p.key, p]));
  return { looks, seated: chairs.map((k) => byKey.get(k) as RoomPerson) };
};

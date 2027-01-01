/**
 * Who gets the keyboard, in every view that can show an open question: ⌘O, the
 * side panel, a card of decide mode. The one place that decides it; the views
 * only say what happened and put the focus where this says.
 *
 * Two rules, each of them learned from a defect:
 * 1. A question that comes by itself never takes the keyboard. Only one that
 *    was open before the view was opened may have it, and only when nobody has
 *    begun anything.
 * 2. What leaves a card never lands in a box that can send, search or resume:
 *    the keys that follow were meant for the card. They go to the messages,
 *    where they scroll, or do nothing.
 *
 * The table is docs/pill-permission-approval-design.md § 4b, and
 * keyboard.test.ts holds every line of it. keyboard-sources.test.ts reads the
 * views for a focus that is set anywhere else. Pure, but for the last two.
 */
export type View = 'window' | 'panel' | 'decide';

/** Where the keyboard is. */
export type Holder =
  | 'card' // an option or a button of the question
  | 'own text' // its text field
  | 'messages' // the scrolling conversation
  | 'reply' // the reply box, with something in it
  | 'empty reply'
  | 'nowhere' // the page: a click on text, or what had it is gone
  | 'decide button'
  | 'elsewhere'; // Find, the search box, another dialog

/** Where it goes. `sessions`: the list, through its search box. `next`: the next card of decide mode. */
export type Goal = 'stay' | 'card' | 'messages' | 'reply' | 'find' | 'sessions' | 'next';

export type Happened =
  /** The view opened. */
  | { what: 'opened'; canReply: boolean }
  /** `r` in the list, "Reply here", a Cancel that leads back to the text. */
  | { what: 'reply asked for' }
  /** A question is on screen. `openBefore`: it was open before the view; `touched`: a key or a click since then. */
  | { what: 'question shown'; openBefore: boolean; touched: boolean }
  /** "↓ Claude asks a question" was pressed. */
  | { what: 'question asked for' }
  /** The card goes: answered anywhere, over, or the next one takes its place. */
  | { what: 'question went' }
  /** The answer from this card arrived. */
  | { what: 'answered' }
  /** A typed reply was sent, or refused. `done`: sent, and nothing more was typed; `away`: the person went to another field. */
  | { what: 'reply came back'; done: boolean; away: boolean }
  /** ⌘1 to ⌘9 with no question open: they quote. `afterCard`: a question just went, or its card left the keys where they are. */
  | { what: 'quote by number'; afterCard: boolean }
  /** The window has the focus again. `asked`: a question is on screen; `justClicked`: the click that brought it back was here. */
  | { what: 'window came back'; asked: boolean; justClicked?: boolean }
  /** The switcher was opened by its shortcut or icon: what is typed next is a search. */
  | { what: 'search asked for' }
  /** Something in the side panel was clicked. */
  | { what: 'panel clicked' }
  /** ↑ or ↓ in the side panel. */
  | { what: 'arrow in the panel' }
  /** A letter in the side panel, as the first key after another app was in front. Not when the person had left an own text. */
  | { what: 'letter after another app' };

const isOf = (holder: Holder, ...some: Holder[]): boolean => some.includes(holder);

export const keyboardGoal = (view: View, holder: Holder, event: Happened): Goal => {
  switch (event.what) {
    case 'opened':
      // The panel follows the list, and decide mode has asked for the reply box by itself.
      return view !== 'window' ? 'stay' : event.canReply ? 'reply' : 'find';
    case 'reply asked for':
      return 'reply';
    case 'question shown':
      return view !== 'panel' && event.openBefore && !event.touched && isOf(holder, 'nowhere', 'empty reply', 'decide button') ? 'card' : 'stay';
    case 'question asked for':
      return 'card';
    case 'question went':
      return isOf(holder, 'card', 'own text') ? 'messages' : 'stay';
    case 'answered':
      if (view === 'decide') return 'next';
      // Its card is about to go, and says so itself; one that has the keys by now can be the next question's.
      return holder === 'nowhere' ? 'messages' : 'stay';
    case 'reply came back':
      // It can take seconds, and a question that is being answered by then keeps the keys.
      if (isOf(holder, 'card', 'own text')) return 'stay';
      // A card left the keys on the messages, or the person reads there. Decide mode goes on all the same.
      if (holder === 'messages') return event.done && view === 'decide' ? 'next' : 'stay';
      if (event.done && view !== 'window') return view === 'decide' ? 'next' : 'sessions';
      return event.away ? 'stay' : 'reply';
    case 'quote by number':
      // The number was meant for the question. A quote would bring the keys to the reply box, and the next ⌘↩ would send it.
      return event.afterCard ? 'stay' : 'reply';
    case 'window came back':
      // What was begun goes on, and a question may have gone while the person was away: that key would act in the list.
      if (isOf(holder, 'card', 'own text', 'messages', 'reply')) return 'stay';
      if (holder === 'empty reply' && (view !== 'panel' || event.justClicked)) return 'stay';
      // Left focused from earlier, an empty reply box in the panel would take the next search, and ↩ would send that.
      if (view === 'panel') return 'sessions';
      return event.asked ? 'messages' : 'reply';
    case 'search asked for':
      // Not from an open question: letters do nothing there, but its ⌘↩ would open a session from the search box.
      return isOf(holder, 'card', 'own text') ? 'stay' : 'sessions';
    case 'panel clicked':
      // A button there must not leave ↑ ↓ dead; a field, or the question, keeps what it was clicked for.
      return isOf(holder, 'nowhere', 'messages') ? 'sessions' : 'stay';
    case 'arrow in the panel':
      return isOf(holder, 'nowhere', 'messages', 'empty reply') ? 'sessions' : 'stay';
    case 'letter after another app':
      // The question went while the person was away, and a letter was never for it: it begins a search, as everywhere in
      // the window. Not from an open question: an own answer may be meant, and its ⌘↩ would open a session from there.
      return view === 'panel' && holder === 'messages' ? 'sessions' : 'stay';
  }
};

/** Keys that begin nothing: held for a shortcut, or the end of the one that opened the view. */
export const beginsNothing = (key: string): boolean => ['Enter', 'Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn'].includes(key);

/** A place on a card: a question, and one of its options or its text field. */
export interface Spot {
  question: number;
  at: number | 'own';
}

/**
 * ↑, ↓ and Esc on a card, and the step to the next question after a number.
 * `options`: how many each question has; `stop`: the option of each that has
 * the keys first. Null: it stays where it is.
 */
export const spotAfter = (
  options: readonly number[],
  stop: readonly number[],
  from: Spot,
  key: 'up' | 'down' | 'escape' | { goTo: number },
): Spot | null => {
  const { question, at } = from;
  if (typeof key === 'object') return key.goTo === question ? null : { question: key.goTo, at: stop[key.goTo] };
  if (key === 'escape') return at === 'own' ? { question, at: stop[question] } : null;
  if (key === 'up') {
    if (at === 'own') return { question, at: options[question] - 1 };
    return at > 0 ? { question, at: at - 1 } : null;
  }
  if (at === 'own') return question + 1 < options.length ? { question: question + 1, at: stop[question + 1] } : null;
  return { question, at: at + 1 < options[question] ? at + 1 : 'own' };
};

/**
 * The messages get the keys. In the side panel they can only have them until
 * the next click or Tab: a click on its text must not keep them from the list.
 */
export const focusMessages = (messages: HTMLElement | null): void => {
  if (messages && !messages.hasAttribute('tabindex')) {
    messages.setAttribute('tabindex', '-1');
    messages.addEventListener('blur', () => messages.removeAttribute('tabindex'), { once: true });
  }
  messages?.focus({ preventScroll: true });
};

/** Who has the keyboard now, by the marks of the views. */
export const holderOf = (el: Element | null): Holder => {
  if (!el || el === el.ownerDocument?.body) return 'nowhere';
  if (el.closest('[data-ask-card]')) return el.closest('[data-ask-own]') ? 'own text' : 'card';
  if (el.matches('[data-messages]')) return 'messages';
  if (el.matches('[data-reply-box]')) return (el as HTMLTextAreaElement).value ? 'reply' : 'empty reply';
  return el.matches('[data-decide] button') ? 'decide button' : 'elsewhere';
};

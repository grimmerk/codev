/**
 * Pasting a picture, or dropping files, on a reply box. The box gets the
 * file's path at its cursor, as one step of its undo. A picture that has no
 * lasting file is saved first (reply-image.ts), which takes a few milliseconds.
 */
import { ClipboardEvent, DragEvent, useRef, useState } from 'react';

import { countUse } from '../count-use';
import { insertAtCursor } from '../quote-reply/reply-box';
import { draftAdded, replyDrafts } from '../reply-drafts';
import { writtenText } from '../written-text';
import { canBeNamed, isPassing, isPicture, nameFiles } from './name-files';

/** Where the file is, when it will still be there in a minute. */
const pathOf = (file: File): string => {
  const path = window.electronAPI.pathForFile(file) || '';
  return isPicture(path) && isPassing(path) ? '' : path;
};

export const useReplyFiles = (
  /** Whose reply it is (a session): what arrives after the box has moved on goes into this one's draft. */
  owner: string,
  /** Something went wrong, or (null) the last thing that did is over. */
  onFailed: (message: string | null) => void,
) => {
  const now = useRef(owner);
  now.current = owner;
  const complained = useRef(false);
  const [saves, setSaves] = useState(0);

  const say = (message: string | null) => {
    if (message || complained.current) onFailed(message);
    complained.current = !!message;
  };

  const add = (box: HTMLTextAreaElement, files: readonly string[], problem: string | null = null) => {
    const good = files.filter(canBeNamed);
    if (good.length) {
      const [before, after] = [box.value.slice(0, box.selectionStart), box.value.slice(box.selectionEnd)];
      const words = nameFiles(good, before, after);
      writtenText.own(owner, box.value, before + words + after);
      insertAtCursor(box, words);
      countUse('reply.file');
    }
    say(good.length < files.length ? 'A file’s name has a line break or a control character in it: rename the file first.' : problem);
  };

  const take = async (box: HTMLTextAreaElement, files: readonly File[]) => {
    const paths = files.map(pathOf);
    if (paths.every(Boolean)) {
      add(box, paths);
      return;
    }
    const at = { text: box.value, from: box.selectionStart, to: box.selectionEnd };
    setSaves((n) => n + 1);
    let problem: string | null = null;
    for (const [i, file] of files.entries()) {
      if (paths[i]) continue;
      try {
        const answer = await window.electronAPI.saveReplyImage(new Uint8Array(await file.arrayBuffer()));
        if (answer.ok === true) paths[i] = answer.path;
        else problem = answer.message;
      } catch (error) {
        problem = `The picture was not saved: ${(error as Error).message}`;
      }
    }
    setSaves((n) => n - 1);
    const known = paths.filter(Boolean);
    if (now.current !== owner || !box.isConnected) {
      const draft = replyDrafts.get(owner);
      const good = known.filter(canBeNamed);
      if (!good.length) return;
      const next = draft + nameFiles(good, draft, '');
      writtenText.own(owner, draft, next);
      replyDrafts.set(owner, next);
      draftAdded(owner);
      return;
    }
    // Where it was pasted. When something was typed since then, at the cursor;
    // and never in place of what was selected meanwhile.
    if (box.value === at.text) box.setSelectionRange(at.from, at.to);
    else if (box.selectionStart !== box.selectionEnd) box.setSelectionRange(box.selectionEnd, box.selectionEnd);
    add(box, known, problem);
  };

  return {
    /** A picture is on its way into the text: a reply sent now would go without it. */
    saving: saves > 0,
    /** For the box itself. */
    box: {
      onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => {
        writtenText.pasting(owner, e.clipboardData.getData('text/plain'));
        const files = Array.from(e.clipboardData.files);
        const pictures = files.filter((file) => file.type.startsWith('image/'));
        if (!pictures.length) return;
        // Copied in the Finder: the clipboard's text is only the names.
        const inFinder = files.every((file) => window.electronAPI.pathForFile(file));
        // Cells or a paragraph copied from an office program bring a picture of themselves: the text is meant.
        if (!inFinder && e.clipboardData.getData('text/plain').trim()) return;
        e.preventDefault();
        void take(e.currentTarget, inFinder ? files : pictures);
      },
      onDragOver: (e: DragEvent<HTMLTextAreaElement>) => {
        if (e.currentTarget.disabled || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      },
      onDrop: (e: DragEvent<HTMLTextAreaElement>) => {
        writtenText.pasting(owner, e.dataTransfer.getData('text/plain'));
        const files = Array.from(e.dataTransfer.files);
        // A box that cannot be written in gets the event all the same.
        if (e.currentTarget.disabled || !files.length) return;
        e.preventDefault();
        e.currentTarget.focus();
        void take(e.currentTarget, files);
      },
    },
  };
};

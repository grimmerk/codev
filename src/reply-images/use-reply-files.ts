/**
 * Pasting a picture, or dropping files, on a reply box (reply-image.ts). The
 * box gets the file's path at its cursor, as one step of its undo.
 */
import { ClipboardEvent, DragEvent, useRef } from 'react';

import { countUse } from '../count-use';
import { replaceText } from '../quote-reply/reply-box';
import { isPicture, withFiles } from './name-files';

const pathOf = (file: File): string => window.electronAPI.pathForFile(file) || '';

export const useReplyFiles = (
  /** Whose reply it is: when the box has moved on to another one, nothing is added. */
  owner: string,
  onFailed: (message: string | null) => void,
) => {
  const now = useRef(owner);
  now.current = owner;
  const complained = useRef(false);
  const say = (message: string | null) => {
    if (message || complained.current) onFailed(message);
    complained.current = !!message;
  };

  const add = (box: HTMLTextAreaElement, files: readonly string[]) => {
    const { text, caret } = withFiles(box.value, box.selectionStart, box.selectionEnd, files);
    replaceText(box, text, caret);
    say(null);
    countUse('reply.file');
  };

  const saveAndAdd = async (box: HTMLTextAreaElement, pictures: readonly File[]) => {
    const mine = owner;
    const saved: string[] = [];
    let problem = '';
    for (const picture of pictures) {
      try {
        const answer = await window.electronAPI.saveReplyImage(new Uint8Array(await picture.arrayBuffer()));
        if (answer.ok === true) saved.push(answer.path);
        else problem = answer.message;
      } catch (error) {
        problem = `The picture was not saved: ${(error as Error).message}`;
      }
    }
    if (now.current !== mine || !box.isConnected) return;
    if (saved.length) add(box, saved);
    say(problem || null);
  };

  return {
    onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const pictures = Array.from(e.clipboardData.files).filter((file) => file.type.startsWith('image/'));
      if (!pictures.length) return;
      // Copied in the Finder: the clipboard's text is only the file's name.
      const paths = pictures.map(pathOf).filter(isPicture);
      if (paths.length === pictures.length) {
        e.preventDefault();
        add(e.currentTarget, paths);
        return;
      }
      // Cells or a paragraph copied from an office program bring a picture of themselves: the text is meant.
      if (e.clipboardData.getData('text/plain').trim()) return;
      e.preventDefault();
      void saveAndAdd(e.currentTarget, pictures);
    },
    onDragOver: (e: DragEvent<HTMLTextAreaElement>) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDrop: (e: DragEvent<HTMLTextAreaElement>) => {
      const files = Array.from(e.dataTransfer.files);
      if (!files.length) return;
      e.preventDefault();
      const paths = files.map(pathOf);
      if (paths.every(Boolean)) add(e.currentTarget, paths);
      // Dragged out of a web page: a picture without a file.
      else void saveAndAdd(e.currentTarget, files);
    },
  };
};

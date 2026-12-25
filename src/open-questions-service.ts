/**
 * The app's side of the open questions above a reply box: reads the end of
 * one transcript for `openQuestions` (cli/open-questions.ts).
 *
 * A long automatic loop can put megabytes between now and the user's last
 * message, a few hundred milliseconds of parsing, and this runs in the main
 * process. So it reads a slice at a time and lets other work go between two.
 * No Electron imports.
 */
import * as fs from 'fs';

import { OpenQuestion, openQuestions } from './cli/open-questions';
import { completeEnd, scanBackwardFrom } from './cli/transcript-pages';
import { createEarlierTextsVisitor } from './cli/turn-end';

/** Further back than this nothing is looked for: what is found until then is the answer. */
export const MAX_QUESTIONS_BYTES = 8 * 1024 * 1024;
const SLICE_BYTES = 512 * 1024;
const CHUNK_BYTES = 256 * 1024;

/** A line too long to parse (an image, mostly): is it something the user sent? Told from its start. */
const isLongPrompt = (head: string): boolean => head.includes('"type":"user"') && !head.includes('"tool_use_id"');

const read = async (fd: number, size: number, maxBytes: number, sliceBytes: number): Promise<OpenQuestion[]> => {
  const visitor = createEarlierTextsVisitor(true);
  let at = completeEnd(fd, size);
  const floor = Math.max(0, at - maxBytes);
  for (let done = false; !done && at > floor; ) {
    const from = at;
    at = scanBackwardFrom(
      fd,
      from,
      (line, start, _length, clipped) => {
        const text = line.toString('utf-8');
        done = clipped ? isLongPrompt(text) : visitor.visit(text);
        return done || from - start >= sliceBytes;
      },
      CHUNK_BYTES,
    );
    if (!done) await new Promise((next) => setImmediate(next));
  }
  return openQuestions(visitor.result());
};

/** Remembers the newest few files: moving through the list asks for the same ones again. */
export const createQuestionsReader = (maxBytes = MAX_QUESTIONS_BYTES, sliceBytes = SLICE_BYTES, keep = 16) => {
  const known = new Map<string, { ino: number; size: number; answer: Promise<OpenQuestion[]> }>();
  return async (file: string): Promise<OpenQuestion[]> => {
    const fd = fs.openSync(file, 'r');
    try {
      const { ino, size } = fs.fstatSync(fd);
      const had = known.get(file);
      if (had && had.ino === ino && had.size === size) return await had.answer;
      const answer = read(fd, size, maxBytes, sliceBytes);
      known.delete(file);
      known.set(file, { ino, size, answer });
      if (known.size > keep) known.delete(known.keys().next().value as string);
      try {
        return await answer;
      } catch (error) {
        known.delete(file);
        throw error;
      }
    } finally {
      fs.closeSync(fd);
    }
  };
};

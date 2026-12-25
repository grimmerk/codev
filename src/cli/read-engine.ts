/** Reads what reply-engine.ts tells from the end of a transcript. */
import { compactedTo, engineAfter, EngineNews, engineOf, ReplyEngine } from './reply-engine';
import { scanLinesBackward } from './session-transcript';

/** The engine of a session by the end of its transcript; null when none is found in the last 4 MB, or the file cannot be read. */
export const readEngine = (file: string, maxBytes = 4 * 1024 * 1024): ReplyEngine | null => {
  const news: EngineNews = {};
  try {
    scanLinesBackward(
      file,
      (line) => {
        if (!line.includes('"assistant"') && !line.includes('"compact_boundary"')) return false;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          return false;
        }
        const compacted = compactedTo(record);
        if (compacted !== undefined && news.compactedTo === undefined) news.compactedTo = compacted;
        news.engine = engineOf(record) ?? undefined;
        return !!news.engine;
      },
      256 * 1024,
      maxBytes,
    );
  } catch {
    return null;
  }
  return engineAfter(null, news);
};

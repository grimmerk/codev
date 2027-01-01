/**
 * What a reply to the person hands over: the files, folders and links it
 * names as a place to look (docs/session-work-design.md). Pure: whether a
 * file exists is asked by `session-work-service.ts`.
 *
 * Judged on real replies (2027-01-02). Most links in a reply are references,
 * the pull request or message it talks about, so only links to a page that was
 * made for the person count. Paths count when they are written in full: a
 * short one, `src/main.ts` or `README.md`, is mostly part of an explanation,
 * and can mean a file of that name somewhere else.
 */

export interface Named {
  /** The path as it was written, or the address. */
  target: string;
  /** `pull`: a pull request, a result only when this session made it. */
  kind: 'path' | 'link' | 'pull';
  /** The words beside it, '' when there are none. */
  about: string;
}

const URL_RE = /https?:\/\/[^\s`"'<>|…，。、；：（）「」『』【】《》)\]]+/g;
const MARKDOWN_LINK = /\[([^\]\n]*)\]\(([^)\n]*)\)/g;
const CODE = /`([^`\n]+)`/g;
const QUOTED = /(["'])((?:~\/|\/)[^"'\n]+)\1/g;
/** Up to a space, or a sign that closes a sentence or a bracket; `\ ` is a space in a command. */
const BARE = /(?<![\w/.~:@\\>…*}-])(?:~\/|\/(?=[^\s/]))(?:\\ |[^\s`"'<>|*，。、；：（）「」『』【】《》)\]])*/g;

const LOCAL_PAGE = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/;
const MADE_PAGE = /^https:\/\/claude\.ai\/(?:code\/)?(?:public\/)?artifacts?\/[\w-]+/;
const PULL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;

export const isLocalPage = (url: string): boolean => LOCAL_PAGE.test(url);

const linkOf = (url: string): Pick<Named, 'target' | 'kind'> | null => {
  const pull = PULL.exec(url);
  if (pull) return { target: pull[0], kind: 'pull' };
  return LOCAL_PAGE.test(url) || MADE_PAGE.test(url) ? { target: url, kind: 'link' } : null;
};

/** A path as written, without what belongs to the sentence or names a line. */
const pathOf = (text: string): string | null => {
  let p = text.trim();
  if (p.startsWith('file:///')) {
    try {
      p = decodeURIComponent(p.slice('file://'.length));
    } catch {
      return null;
    }
  }
  if (!/^(?:~\/|\/(?!\/))/.test(p)) return null;
  p = p.replace(/[.,;:!?]+$/, '').replace(/(?::\d+(?:[-:]\d+)*|#L?\d+(?:-L?\d+)?)$/, '');
  // A pattern or a placeholder is no file.
  return p.length < 2 || p.length > 1000 || /[*<>]|\.\.\.|…|\0/.test(p) ? null : p;
};

const MAX_ABOUT = 60;
/** What is longer is data, not a line of a reply, and the rules here would take minutes for it. */
const MAX_LINE = 2000;
const MAX_IN_LINE = 40;

/** Words without what they name and without Markdown. */
const wordsOf = (line: string): string => {
  const words = line
    .replace(MARKDOWN_LINK, (_, label: string) => (/^\s*`?[~/]/.test(label) ? ' ' : label))
    .replace(URL_RE, ' ')
    .replace(/`[~/][^`]*`/g, ' ')
    .replace(QUOTED, ' ')
    .replace(BARE, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(?:[-*+>#]+|\d+[.)])\s+/, '')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    // What stood around it: a colon, a dash, empty brackets.
    .replace(/[（(]\s*[)）]/g, ' ')
    .replace(/^[\s:：,，。.;；—–-]+|[\s:：,，;；—–-]+$/g, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(words) ? words : '';
};

const cutWords = (words: string): string => {
  const points = Array.from(words);
  return points.length > MAX_ABOUT ? `${points.slice(0, MAX_ABOUT - 1).join('')}…` : words;
};

/** The end of a sentence, or of a cell of a table. */
const CLAUSES = /[。；！？;!?|]|\.(?=\s|$)/;

/** What a line says about the thing at `at`: the sentence up to it, else the one behind it. */
const wordsAround = (line: string, at: number, length: number): string => {
  const clauses = (part: string): string[] => part.split(CLAUSES).map(wordsOf).filter(Boolean);
  let before = line.slice(0, at);
  let behind = line.slice(at + length);
  // In a command, `open ~/a.html`: the rest of the command says nothing.
  if (before.split('`').length % 2 === 0) {
    before = before.slice(0, before.lastIndexOf('`'));
    behind = behind.slice(behind.indexOf('`') + 1);
  }
  return clauses(before).pop() ?? clauses(behind)[0] ?? '';
};

/** Everything a reply names that can be opened, in its order, each once. Pure. */
export const namedIn = (text: string): Named[] => {
  if (!/https?:\/\/|[~/]/.test(text)) return [];
  const found = new Map<string, Named>();
  let fence = false;
  /** The last line of words above, for a path that stands alone. */
  let above = '';
  for (const whole of text.split('\n')) {
    const line = whole.slice(0, MAX_LINE);
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    type Found = { named: Omit<Named, 'about'>; label?: string };
    const here: (Found & { at: number; length: number })[] = [];
    let rest = line;
    /** `read` says what a match names, null for nothing, undefined to leave it to the next rule. `next` is the sign behind it. */
    const take = (re: RegExp, read: (groups: string[], next: string) => Found | null | undefined) => {
      rest = rest.replace(re, (...args) => {
        const groups = args.slice(0, -2) as string[];
        const [at, all] = args.slice(-2) as [number, string];
        const { length } = groups[0];
        const got = read(groups, all[at + length] ?? '');
        if (got) here.push({ at, length, ...got });
        // Its place is kept, so that what stands behind it has the right one.
        return got === undefined ? groups[0] : ' '.repeat(length);
      });
    };
    const path = (p: string | null): Omit<Named, 'about'> | null => (p ? { target: p, kind: 'path' } : null);
    take(MARKDOWN_LINK, ([, label, inside]) => {
      // `(<path with spaces> "title")`
      const to = inside.replace(/"[^"]*"\s*$/, '').trim().replace(/^<(.*)>$/, '$1');
      const named = /^https?:/.test(to) ? linkOf(to) : path(pathOf(to));
      return named && { named, label: wordsOf(label) };
    });
    take(URL_RE, ([url]) => {
      const named = linkOf(url.replace(/[.,;:!?]+$/, ''));
      return named && { named };
    });
    if (!fence) {
      take(CODE, ([, code]) => {
        // `open ~/a.html` is a command with a path in it.
        if (!/^\s*(?:~?\/|file:)/.test(code)) return undefined;
        const named = path(pathOf(code));
        return named && { named };
      });
    }
    take(QUOTED, ([, , quoted]) => {
      const named = path(pathOf(quoted));
      return named && { named };
    });
    take(BARE, ([bare], next) => {
      // It went on with a sign that makes it a pattern or a placeholder.
      if (/[*<…]/.test(next)) return null;
      const named = path(pathOf(bare.replace(/\\ /g, ' ')));
      return named && { named };
    });
    for (const { named, label, at, length } of here.sort((a, b) => a.at - b.at).slice(0, MAX_IN_LINE)) {
      const had = found.get(named.target);
      if (had?.about) continue;
      const about = cutWords(label || (fence ? '' : wordsAround(line, at, length)) || above);
      if (!had) found.set(named.target, { ...named, about });
      else had.about = about;
    }
    const words = fence ? '' : wordsOf(line);
    if (words) above = words;
  }
  return [...found.values()];
};

/** What is known of a file before it is opened. */
export interface FileKind {
  isDirectory: boolean;
  isFile: boolean;
  /** Any of its execute bits. */
  isExecutable: boolean;
  /** A folder that has `Contents` in it: a program or another bundle, whatever its name. */
  isBundle: boolean;
  /** A file that is not what its name says: a Finder alias, which opens something else, or an empty one, as old aliases are. */
  isAlias: boolean;
  /** When the folder was made, if it is a whole repository or worktree; else null. */
  repositorySince: number | null;
}

/** Documents, pictures, films, sound. Only these are opened; a program, a script and whatever is not known here is shown in the Finder. */
const DOCUMENTS = new Set(
  ('png jpg jpeg gif webp heic heif tif tiff bmp svg pdf epub cbz txt md markdown rtf csv tsv json log srt vtt html htm ' +
    'docx xlsx pptx mp4 m4v mov webm mp3 m4a wav aif aiff flac ogg usdz').split(' '),
);

const extensionOf = (p: string): string => /[^/.][^/]*\.([^./]+)\/*$/.exec(p)?.[1].toLowerCase() ?? '';

/**
 * Open it, or show where it is? `names`: the path as written and the real one
 * behind it, since a link can have any name. Pure.
 */
export const howToOpen = (names: readonly string[], kind: FileKind): 'open' | 'show' => {
  if (kind.isDirectory) return !kind.isBundle && names.every((n) => !/[a-z]/.test(extensionOf(n))) ? 'open' : 'show';
  return kind.isFile && !kind.isExecutable && !kind.isAlias && names.every((n) => DOCUMENTS.has(extensionOf(n))) ? 'open' : 'show';
};

/**
 * A folder that is only where things lie: the home folder, the ones right in
 * it, the folders of a program's own (`~/.tool/logs`), the top two levels of
 * the disk. A reply names them in passing. Pure.
 */
const isOnlyAPlace = (folder: string, home: string): boolean => {
  const clean = folder.replace(/\/+$/, '');
  if (/[a-z]/.test(extensionOf(clean))) return false;
  if (clean === home || home.startsWith(`${clean}/`)) return true;
  const inHome = clean.startsWith(`${home}/`);
  const levels = (inHome ? clean.slice(home.length) : clean).split('/').filter(Boolean).length;
  return levels <= (inHome && !clean.startsWith(`${home}/.`) ? 1 : 2);
};

/**
 * Is a path that is there a result, or only part of an explanation? Not: a
 * place, an installed program, a repository that was there before. Pure.
 */
export const isResult = (file: string, kind: FileKind, home: string, since: number): boolean =>
  kind.isDirectory
    ? !isOnlyAPlace(file, home) && (kind.repositorySince === null || kind.repositorySince >= since)
    : kind.isFile && !(kind.isExecutable && !extensionOf(file));

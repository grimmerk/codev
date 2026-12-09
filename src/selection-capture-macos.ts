/**
 * macOS implementation of the selection-capture deps (see selection-capture.ts).
 *
 * The Accessibility read and the ⌘C keystroke run as small JXA scripts through
 * `osascript`, so no native module is added. Both call the C APIs directly
 * (AXUIElement, CGEvent) instead of going through System Events: that avoids a
 * second permission prompt ("CodeV wants to control System Events") and the
 * slow `first process whose frontmost is true` lookup. They still need
 * CodeV to be trusted under Privacy & Security → Accessibility; osascript runs
 * as CodeV's child, so macOS attributes the access to CodeV.
 */
import { execFile } from 'child_process';
import { clipboard, NativeImage, systemPreferences } from 'electron';
import {
  CaptureDeps,
  ClipboardSnapshot,
  CopyResult,
} from './selection-capture';

// AXSelectedText of the focused element of the frontmost app. Prints nothing
// when the app is CodeV itself (argv[0] is our pid) or exposes no selection.
const AX_SELECTED_TEXT_SCRIPT = `
ObjC.import('AppKit');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
function run(argv) {
  const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  if (!app || app.isNil()) return '';
  const pid = app.processIdentifier;
  if (String(pid) === String(argv[0])) return '';
  const axApp = $.AXUIElementCreateApplication(pid);
  const focused = Ref();
  if ($.AXUIElementCopyAttributeValue(axApp, $('AXFocusedUIElement'), focused) !== 0) return '';
  const selected = Ref();
  if ($.AXUIElementCopyAttributeValue(focused[0], $('AXSelectedText'), selected) !== 0) return '';
  const value = ObjC.unwrap(selected[0]);
  return typeof value === 'string' ? value : '';
}
`;

// Post ⌘C (virtual key 8 = "c" on ANSI layouts) to the frontmost app and wait
// up to argv[0] ms for the pasteboard change count to move. The flags are set
// explicitly, so the ⌃ the user may still be holding from ⌃⌘E is not added.
const COPY_AND_WAIT_SCRIPT = `
ObjC.import('AppKit');
ObjC.bindFunction('CGEventCreateKeyboardEvent', ['void *', ['void *', 'unsigned short', 'bool']]);
ObjC.bindFunction('CGEventSetFlags', ['void', ['void *', 'unsigned long long']]);
ObjC.bindFunction('CGEventPost', ['void', ['unsigned int', 'void *']]);
function run(argv) {
  const timeoutMs = parseInt(argv[0], 10) || 400;
  const pb = $.NSPasteboard.generalPasteboard;
  const before = Number(pb.changeCount);
  const commandFlag = 0x100000;
  const down = $.CGEventCreateKeyboardEvent(null, 8, true);
  $.CGEventSetFlags(down, commandFlag);
  const up = $.CGEventCreateKeyboardEvent(null, 8, false);
  $.CGEventSetFlags(up, commandFlag);
  $.CGEventPost(0, down);
  $.CGEventPost(0, up);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (Number(pb.changeCount) !== before) return 'changed';
    delay(0.01);
  }
  return Number(pb.changeCount) !== before ? 'changed' : 'unchanged';
}
`;

function runJxa(script: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'osascript',
      ['-l', 'JavaScript', '-e', script, ...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout.replace(/\n$/, ''));
      },
    );
  });
}

// Formats Electron reports that we can write back faithfully.
const RESTORABLE_FORMATS = new Set([
  'text/plain',
  'text/html',
  'text/rtf',
  'image/png',
  'image/tiff',
]);

interface ElectronSnapshot extends ClipboardSnapshot {
  text: string;
  html: string;
  rtf: string;
  image: NativeImage | null;
}

export function createMacCaptureDeps(): CaptureDeps {
  return {
    isAccessibilityTrusted: () =>
      systemPreferences.isTrustedAccessibilityClient(false),

    readAXSelectedText: async () => {
      const out = await runJxa(AX_SELECTED_TEXT_SCRIPT, [String(process.pid)], 1500);
      return out === '' ? null : out;
    },

    snapshotClipboard: (): ElectronSnapshot => {
      const formats = clipboard.availableFormats();
      const image = clipboard.readImage();
      return {
        restorable: formats.every((f) => RESTORABLE_FORMATS.has(f)),
        text: clipboard.readText(),
        html: clipboard.readHTML(),
        rtf: clipboard.readRTF(),
        image: image.isEmpty() ? null : image,
      };
    },

    restoreClipboard: (snapshot: ClipboardSnapshot) => {
      const s = snapshot as ElectronSnapshot;
      const data: Electron.Data = {};
      if (s.text) data.text = s.text;
      if (s.html) data.html = s.html;
      if (s.rtf) data.rtf = s.rtf;
      if (s.image) data.image = s.image;
      if (Object.keys(data).length === 0) clipboard.clear();
      else clipboard.write(data);
    },

    sendCopyAndWait: async (timeoutMs: number): Promise<CopyResult> => {
      const out = await runJxa(COPY_AND_WAIT_SCRIPT, [String(timeoutMs)], timeoutMs + 1500);
      return { changed: out.trim() === 'changed' };
    },

    readClipboardText: () => clipboard.readText(),
  };
}

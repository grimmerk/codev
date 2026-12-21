/**
 * The two macOS calls pill-handback.ts needs, through `osascript -l
 * JavaScript` (JXA's Objective-C bridge): which app is in front, and put an
 * app in front again. AppKit's NSWorkspace / NSRunningApplication, so no
 * Apple Events and no Automation prompt. Main process only.
 */
import { execFile } from 'child_process';

const JXA_TIMEOUT_MS = 3000;

const jxa = (script: string): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      'osascript',
      ['-l', 'JavaScript', '-e', script],
      { timeout: JXA_TIMEOUT_MS },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout).trim());
      },
    );
  });

/** The pid of the app in front now, or null when it cannot be read. */
export const frontmostPid = async (): Promise<number | null> => {
  const out = await jxa(
    'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier',
  );
  const pid = Number(out);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

/** Put the app with this pid in front (its own front window first). */
export const activatePid = (pid: number): void => {
  if (!Number.isInteger(pid) || pid <= 0) return;
  // NSApplicationActivateIgnoringOtherApps = 2; the pid is an integer, so
  // nothing else reaches the script text.
  jxa(
    `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(2)`,
  ).catch((err) =>
    console.error(
      '[notch-pill] could not give the front back:',
      err?.message ?? err,
    ),
  );
};

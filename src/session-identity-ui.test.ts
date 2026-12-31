import { describe, expect, it } from 'vitest';

import type { SessionIdentity } from './cli/session-identity-fields';
import { detailRows } from './session-identity-ui';

const identity = (over: Partial<SessionIdentity> = {}): SessionIdentity => ({
  title: 'cart badge',
  titleKind: 'custom',
  sessionId: '6b2d4f1a-4444-4444-8444-ddddddddddd4',
  account: 'main',
  projectPath: '/w/shop',
  transcriptPath: null,
  transcriptOutsideProjectSlug: false,
  resumeCommand: 'cd /w/shop && claude --resume 6b2d4f1a',
  reference: 'cart badge (6b2d4f1a)',
  ...over,
});
const notes = (i: SessionIdentity) =>
  detailRows(i).flatMap((r) => (r.note ? [`${r.key}: ${r.note}`] : []));

describe('detailRows', () => {
  it('says beside the resume command, and only there, that its Codex account is a guess', () => {
    expect(notes(identity())).toEqual([]);
    expect(notes(identity({ codexUnsure: true }))).toEqual([
      expect.stringMatching(/^resumeCommand: git did not say whose repository/),
    ]);
  });
});

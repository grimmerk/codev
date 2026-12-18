import { execFileSync } from 'child_process';
import * as fs from 'fs';
import { builtinModules } from 'module';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { shellQuote } from './shell-quote';

describe('shellQuote', () => {
  it('round-trips any string through sh unchanged', () => {
    const inputs = ['', 'plain', "it's", "''", 'a b\tc', '$HOME `id` $(id) "x"', 'line1\nline2', '; rm -rf /tmp/x'];
    for (const s of inputs) {
      const out = execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(s)}`], { encoding: 'utf8' });
      expect(out).toBe(s);
    }
  });
});

// background-session.ts is imported by switcher-ui.tsx, so it is bundled into
// the renderer (webpack target 'web'). A Node built-in anywhere in its import
// graph breaks `yarn make` while tsc and vitest (Node) stay green, so walk the
// graph of relative imports and fail on any built-in.
describe('renderer-safe modules', () => {
  const builtins = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
  const srcDir = path.resolve(__dirname, '..');

  const resolveRelative = (from: string, spec: string): string | undefined => {
    const base = path.resolve(path.dirname(from), spec);
    return ['.ts', '.tsx', '/index.ts'].map((ext) => base + ext).find((p) => fs.existsSync(p));
  };

  const builtinsReachedFrom = (entry: string): string[] => {
    const found: string[] = [];
    const seen = new Set<string>();
    const stack = [entry];
    while (stack.length) {
      const file = stack.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const src = fs.readFileSync(file, 'utf8');
      // `import type` is erased at compile time and never reaches the bundle.
      const specs = [...src.matchAll(/^\s*(?:import(?!\s+type\b)|export)\b[^'"]*?from\s+'([^']+)'|require\('([^']+)'\)|import\('([^']+)'\)|^\s*import\s+'([^']+)'/gm)]
        .map((m) => m[1] || m[2] || m[3] || m[4]);
      for (const spec of specs) {
        if (builtins.has(spec)) found.push(`${path.relative(srcDir, file)} -> ${spec}`);
        else if (spec.startsWith('.')) {
          const next = resolveRelative(file, spec);
          if (next) stack.push(next);
        }
      }
    }
    return found;
  };

  it('background-session.ts reaches no Node built-in', () => {
    expect(builtinsReachedFrom(path.join(srcDir, 'background-session.ts'))).toEqual([]);
  });

  it('the walk does see a built-in when one is reachable', () => {
    expect(builtinsReachedFrom(path.join(srcDir, 'cli', 'session-identity.ts')).length).toBeGreaterThan(0);
  });
});

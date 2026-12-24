/**
 * src/cli is compiled on its own into the app's Resources/cli (forge.config.ts)
 * and is what the `codev` command, the Codex MCP server and scheduled sends run
 * from there. A file it imports from outside moves tsc's common root up, every
 * script lands one folder deeper, and all of them stop with "Cannot find
 * module". Nothing else notices: tsc and the tests stay green.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

describe('src/cli', () => {
  it('imports nothing from outside itself', () => {
    const outside = fs
      .readdirSync(__dirname)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap((f) =>
        [...fs.readFileSync(path.join(__dirname, f), 'utf-8').matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]*)['"]/g)]
          .map((m) => m[1])
          .filter((to) => path.relative(__dirname, path.resolve(__dirname, path.dirname(f), to)).startsWith('..'))
          .map((to) => `${f} → ${to}`),
      );
    expect(outside).toEqual([]);
  });
});

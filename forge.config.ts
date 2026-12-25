import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { WebpackPlugin } from '@electron-forge/plugin-webpack';
import type { ForgeConfig } from '@electron-forge/shared-types';

import { devServerPorts } from './src/instance';
import { placePillAddon } from './src/pill-no-activate';
import { mainConfig } from './webpack.main.config';
import { preloadConfig } from './webpack.preload.config';
import { rendererConfig } from './webpack.renderer.config';

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

// The full-text search sidecar, built by prebuild.sh (`cargo build --release`
// for the host architecture). Shipped as Contents/Resources/codev-index when
// present; a build without it still works, with `text:` search unavailable.
const CODEV_INDEX_BIN = 'native/codev-index/target/release/codev-index';
const hasCodevIndex = fs.existsSync(CODEV_INDEX_BIN);
if (!hasCodevIndex) {
  console.warn(
    `[forge] ${CODEV_INDEX_BIN} not built — packaging without full-text transcript search`,
  );
}

// Ensure compatibility with Electron Forge v7
const config: ForgeConfig = {
  hooks: {
    // The pill's native addon, for the notarized build only (never `mas`).
    // buildPath is Contents/Resources/app; signing comes after this hook.
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform) => {
      placePillAddon(platform, path.dirname(buildPath), () => {
        execFileSync('sh', ['native/pill-no-activate/build.sh'], { stdio: 'inherit' });
      });
    },
    generateAssets: async () => {
      fs.writeFileSync(
        './src/build.json',
        JSON.stringify({
          BUILD_TYPE: process.env.BUILD_TYPE,
        }),
      );
      // Compile the codev CLIs — `account` and `session` — (plain fs/os/path
      // TS, everything they import lives in src/cli — no bundling needed)
      // into resources/cli. Shipped via extraResource below and run
      // through the app binary with ELECTRON_RUN_AS_NODE (see accounts.sh
      // codev() launcher). Clean first — tsc never removes stale output, so
      // a renamed source would otherwise ship both old and new .js.
      fs.rmSync('./resources/cli', { recursive: true, force: true });
      execFileSync(
        './node_modules/.bin/tsc',
        [
          'src/cli/account-manager.ts',
          'src/cli/codev-account.ts',
          'src/cli/codev-session.ts',
          'src/cli/codev-suggest.ts',
          'src/cli/codev-queue.ts',
          // An import from outside src/cli would move every file one folder down
          // (resources/cli/cli/…), and nothing would find the CLI. With this, tsc fails.
          '--rootDir',
          'src/cli',
          '--outDir',
          'resources/cli',
          '--module',
          'commonjs',
          '--target',
          'es2020',
          '--esModuleInterop',
          '--skipLibCheck',
        ],
        { stdio: 'inherit' },
      );
    },
  },
  packagerConfig: {
    appBundleId: 'com.lifeoverflow.switchv',
    icon: 'images/icon',
    extraResource: [
      // '../server/SwitchV-server-macos',
      // '../server/prisma/schema.prisma',
      'node_modules/prisma',
      'node_modules/@prisma/engines/migration-engine-darwin',
      // 'node_modules/@prisma/engines/introspection-engine-darwin',
      // 'node_modules/@prisma/engines/libquery_engine-darwin.dylib.node',
      // 'node_modules/@prisma/engines/prisma-fmt-darwin',
      '../node_modules',
      'images/MenuBar.png',
      'images/MenuBar@2x.png',
      'resources/cli',
      ...(hasCodevIndex ? [CODEV_INDEX_BIN] : []),
    ],
    extendInfo: {
      LSUIElement: true,
      LSMinimumSystemVersion: '12.0',
      // NSAccessibilityUsageDescription: 'CodeV needs accessibility access to automatically copy selected text when using the Cmd+Ctrl+E shortcut.',
    },
    osxSign: {},
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({}),
    new MakerZIP({}, ['darwin', 'mas']),
    new MakerRpm({}),
    new MakerDeb({}),
  ],
  plugins: [
    new WebpackPlugin({
      devContentSecurityPolicy:
        "default-src * self blob: data: gap:; style-src * self 'unsafe-inline' blob: data: gap:; script-src * 'self' 'unsafe-eval' 'unsafe-inline' blob: data: gap:; object-src * 'self' blob: data: gap:; img-src * self 'unsafe-inline' blob: data: gap:; connect-src self * 'unsafe-inline' blob: data: gap:; frame-src * self blob: data: gap:;",
      mainConfig,
      // 3000/9000 normally; per-name ports with CODEV_INSTANCE so a second
      // `yarn start` can run beside another one (src/instance.ts).
      ...devServerPorts(process.env),
      renderer: {
        config: rendererConfig,
        entryPoints: [
          {
            html: './src/switcher.html',
            js: './src/switcher-renderer.ts',
            name: 'switcher_window',
            preload: {
              js: './src/preload.ts',
              config: preloadConfig,
            },
          },
          {
            html: './src/ai-assistant.html',
            js: './src/ai-assistant-renderer.ts',
            name: 'ai_assistant_window',
            preload: {
              js: './src/preload.ts',
              config: preloadConfig,
            },
          },
          {
            html: './src/settings.html',
            js: './src/SettingsWindow.tsx',
            name: 'settings_window',
            preload: {
              js: './src/preload.ts',
              config: preloadConfig,
            },
          },
          {
            html: './src/notch-pill.html',
            js: './src/notch-pill-renderer.ts',
            name: 'notch_pill_window',
            preload: {
              js: './src/preload.ts',
              config: preloadConfig,
            },
          },
        ],
      },
    }),
  ],
};

export default config;

#!/usr/bin/env node
/**
 * Build the standalone `codev` CLI package into cli-dist/ (`yarn build:cli`).
 *
 * The package runs on plain Node (>= 20) without the CodeV app. It is bundled
 * by webpack — already a dependency of the app build — from src/cli/codev.ts,
 * which imports the very modules the app compiles into Resources/cli, so the
 * app and the package cannot carry two implementations of one rule. See
 * docs/standalone-cli.md.
 *
 * Output (cli-dist/ is git-ignored; nothing here is published — `npm pack
 * cli-dist` makes the tarball, and publishing is a separate, manual step):
 *   cli-dist/codev.js      one self-contained file, no dependencies
 *   cli-dist/package.json  name, bin, engines; version = the app's version
 *   cli-dist/README.md, cli-dist/LICENSE
 */

const fs = require('fs');
const path = require('path');
const webpack = require('webpack');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'cli-dist');
const appPkg = require(path.join(ROOT, 'package.json'));

// Placeholder name: the npm name is grimmer's call before the first publish.
const PACKAGE_NAME = 'codev-cli';
const MIN_NODE = 20;

const config = {
  mode: 'production',
  target: `node${MIN_NODE}`,
  context: ROOT,
  entry: './src/cli/codev.ts',
  output: {
    path: OUT,
    // A bin, not a library: nothing is exported for require().
    filename: 'codev.js',
  },
  // Stack traces in bug reports should name real functions.
  optimization: { minimize: false },
  devtool: false,
  resolve: { extensions: ['.ts', '.js'] },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        use: {
          loader: 'ts-loader',
          options: {
            transpileOnly: true,
            // CommonJS output keeps `require.main === module` meaning "this
            // module is the entry" inside the bundle, so the imported CLI
            // modules do not run their own mains.
            compilerOptions: { module: 'commonjs', sourceMap: false },
          },
        },
      },
    ],
  },
  plugins: [
    new webpack.BannerPlugin({
      banner: '#!/usr/bin/env node',
      raw: true,
      entryOnly: true,
    }),
    new webpack.DefinePlugin({
      CODEV_CLI_VERSION: JSON.stringify(appPkg.version),
    }),
  ],
  // The CLI modules import only Node built-ins; anything else would mean the
  // bundle grew a dependency the app's Resources/cli copy does not have.
  externalsPresets: { node: true },
  stats: 'errors-warnings',
};

const packageJson = {
  name: PACKAGE_NAME,
  version: appPkg.version,
  description:
    'codev CLI without the CodeV app: find, read and resume Claude Code sessions across accounts',
  license: appPkg.license,
  repository: appPkg.repository,
  homepage: 'https://github.com/grimmerk/codev#install-the-cli-without-the-app',
  bin: { codev: 'codev.js' },
  files: ['codev.js', 'README.md', 'LICENSE'],
  engines: { node: `>=${MIN_NODE}` },
  // `ps`, POSIX paths and shell quoting: not built or tested for Windows.
  os: ['darwin', 'linux'],
};

const README = `# ${PACKAGE_NAME}

The \`codev\` command from [CodeV](https://github.com/grimmerk/codev), without the
app: find, read and resume Claude Code sessions across accounts, and manage the
account registry. Built from the same sources the app ships.

\`\`\`sh
codev session list --limit 5 --pretty
codev session show "<title or id>"
eval "$(codev session resume "<title or id>")"
codev account list
\`\`\`

Needs Node ${MIN_NODE} or newer. See the project README, "Install the CLI without the app".
`;

fs.rmSync(OUT, { recursive: true, force: true });
webpack(config, (err, stats) => {
  if (err || stats.hasErrors() || stats.hasWarnings()) {
    console.error(err || stats.toString('errors-warnings'));
    process.exit(1);
  }
  const bundle = path.join(OUT, 'codev.js');
  fs.chmodSync(bundle, 0o755);
  fs.writeFileSync(
    path.join(OUT, 'package.json'),
    JSON.stringify(packageJson, null, 2) + '\n',
  );
  fs.writeFileSync(path.join(OUT, 'README.md'), README);
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(OUT, 'LICENSE'));
  const kb = (fs.statSync(bundle).size / 1024).toFixed(0);
  console.log(
    `✓ ${PACKAGE_NAME}@${appPkg.version} → ${path.relative(ROOT, OUT)}/ (codev.js ${kb} KB)`,
  );
});

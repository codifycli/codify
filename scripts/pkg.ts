import chalk from 'chalk'
import { execSync } from 'node:child_process'
import fs from 'node:fs/promises'

import { RUNTIME_DEPENDENCIES } from './bundle-config.js'

// The tarballs to build: PKG_TARGETS (comma separated) or macOS and Linux. Windows targets (win32-x64, win32-arm64) need
// 7z (oclif unpacks Node's Windows build with it) and the launcher in windows/launcher/dist (windows/launcher/build.sh).
const DEFAULT_TARGETS = 'darwin-arm64,darwin-x64,linux-x64,linux-arm64'
const targets = (process.env.PKG_TARGETS || DEFAULT_TARGETS).split(',').map((t) => t.trim()).filter(Boolean)
const unixTargets = targets.filter((t) => !t.startsWith('win32-'))
const windowsTargets = targets.filter((t) => t.startsWith('win32-'))
// bash everywhere: the release runners (macOS, Ubuntu) have it, zsh isn't on Ubuntu
const shell = '/bin/bash'
// bin/dev.js's shebang passes tsx an argument, which only macOS splits: Linux's env would look for a program named
// "tsx --no-warnings=..."
const devCli = 'tsx --no-warnings=ExperimentalWarning ./bin/dev.js'

// Create .build folder if it does not exist
try {
  await fs.mkdir('./.build')
} catch (err) {}

console.log(chalk.magenta('Removing everything in ./.build except tmp'))
await fs.readdir('./.build')
  .then((files) =>
    Promise.all(
      files.map(file => file === 'tmp'
        ? undefined
        : fs.rm(`./.build/${file}`, { recursive: true })
      )
    )
  );

console.log(chalk.magenta('Copying files to ./.build'))
await Promise.all([
  fs.cp('package.json', './.build/package.json'),
  fs.cp('package-lock.json', './.build/package-lock.json'),
  fs.cp('./bin', './.build/bin/', { recursive: true }),
  fs.cp('./shims', './.build/shims/', { recursive: true }),
  fs.cp('README.md', './.build/README.md'),
]);

console.log(chalk.magenta('Esbuild src'))
execSync('tsx esbuild.ts', { shell })

// Everything else is bundled into dist/ by esbuild.ts
console.log(chalk.magenta(`Keeping only the runtime dependencies: ${RUNTIME_DEPENDENCIES.join(', ')}`))
const buildPackageJson = JSON.parse(await fs.readFile('./.build/package.json', 'utf8'))
buildPackageJson.dependencies = Object.fromEntries(RUNTIME_DEPENDENCIES.map((name) => {
  const version = buildPackageJson.dependencies[name]
  if (!version) {
    throw new Error(`${name} is a runtime dependency (scripts/bundle-config.ts) but not a dependency in package.json`)
  }

  return [name, version]
}))
delete buildPackageJson.devDependencies
await fs.writeFile('./.build/package.json', JSON.stringify(buildPackageJson, null, 2) + '\n')

console.log(chalk.magenta('Generating static help/version files'))
await fs.mkdir('./.build/dist/static', { recursive: true });
const helpOutput = execSync(`${devCli} --help`, {
  shell,
  env: { ...process.env, FORCE_COLOR: '1' },
}).toString();
const versionOutput = execSync(`${devCli} --version`, { shell }).toString().trim();
await fs.writeFile('./.build/dist/static/help.txt', helpOutput, 'utf8');
// The platform part (darwin-arm64) is the build machine's: the launcher fills in its own (scripts/patch-oclif.ts)
await fs.writeFile('./.build/dist/static/version.txt', versionOutput.replace(/ \S+-\S+ node-/, ' @PLATFORM@ node-') + '\n', 'utf8');

const commandFiles = await fs.readdir('./src/commands');
const commands = commandFiles
  .filter(f => f.endsWith('.ts') && !f.startsWith('index'))
  .map(f => f.replace(/\.ts$/, ''));
for (const cmd of commands) {
  const cmdHelp = execSync(`${devCli} ${cmd} --help`, {
    shell,
    env: { ...process.env, FORCE_COLOR: '1' },
  }).toString();
  await fs.writeFile(`./.build/dist/static/${cmd}-help.txt`, cmdHelp, 'utf8');
}
console.log(chalk.magenta(`Generated help files for: ${commands.join(', ')}`))

console.log(chalk.magenta('Install production dependencies'))
execSync('npm install --production', { cwd: './.build', shell })

// node-pty's files for other platforms are removed by scripts/pretarball.sh, in oclif's packing workspace (oclif installs
// the dependencies again there, so changes to ./.build/node_modules never reach the tarballs). oclif runs it once per
// `pack tarballs`, so each Windows target is packed on its own (CODIFY_PACK_TARGET tells pretarball.sh which).

if (unixTargets.some((t) => t.startsWith('darwin-'))) {
  console.log(chalk.magenta('Running oclif pkg macos'))
  execSync('oclif pack macos -r .', { cwd: './.build', shell });
}

if (unixTargets.length > 0) {
  console.log(chalk.magenta(`Running oclif pkg tarballs (${unixTargets.join(', ')})`))
  execSync(`oclif pack tarballs -r . -t ${unixTargets.join(',')}`, { cwd: './.build', shell })
}

for (const target of windowsTargets) {
  console.log(chalk.magenta(`Running oclif pkg tarballs (${target})`))
  execSync(`oclif pack tarballs -r . -t ${target}`, {
    cwd: './.build',
    env: { ...process.env, CODIFY_PACK_TARGET: target },
    shell,
  })
}

console.log(chalk.magenta('Copying files back'))
await Promise.all([
  ignoreError(() => fs.rename('./.build/README.md', './README.md')),
]);

async function ignoreError(fn: () => Promise<any> | any): Promise<void> {
  try {
    await fn();
  } catch (e) {
  }
}

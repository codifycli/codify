// Builds the apt repository for a release: a .deb per Linux architecture, made from the tarballs the release uploaded,
// and the signed index apt reads. The Release workflow uploads the result to releases.codifycli.com/apt.
//
//   node scripts/apt-repo.ts --version 2.1.1 --sha abc1234 --out .build/apt --gpg-key <key id>
//   node scripts/apt-repo.ts --channel stable --out .build/apt   # unsigned, for a local look
//
// Needs dpkg-deb (Debian, Ubuntu) and, to sign, gpg with the key imported (GPG_PASSPHRASE if it has one).
//
// Layout (a standard repository: `deb [signed-by=...] https://releases.codifycli.com/apt stable main`):
//   codify.gpg                                    the public key users put in /etc/apt/keyrings
//   pool/main/c/codify/codify_<version>_<arch>.deb
//   dists/stable/InRelease, Release, Release.gpg  signed; list the indexes and their hashes
//   dists/stable/main/binary-<arch>/Packages(.gz) and by-hash/SHA256/<hash> copies (Acquire-By-Hash), so a cached
//     index never mismatches the Release that names it
// Packages lists only this release: apt installs the newest, and the older .debs stay in the pool.
//
// The package installs the tarball in /usr/lib/codify and a /usr/bin/codify wrapper that leaves updates to apt, like the
// Homebrew formula (scripts/homebrew-formula.ts).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const HOST = 'https://releases.codifycli.com';
const BIN = 'codify';
const SUITE = 'stable';
const COMPONENT = 'main';
const MAINTAINER = 'Codify <support@codifycli.com>';

const ARCHES = [
  { deb: 'amd64', target: 'linux-x64' },
  { deb: 'arm64', target: 'linux-arm64' },
] as const;

const UPDATE_COMMAND = 'sudo apt update && sudo apt install codify';
const WRAPPER = `#!/bin/sh
# Installed by the codify package: apt updates Codify, not \`codify update\` (see scripts/apt-repo.ts in codifycli/codify)
export CODIFY_DISABLE_AUTOUPDATE=1
export CODIFY_REDIRECTED=1
export CODIFY_UPDATE_COMMAND="${UPDATE_COMMAND}"
export CODIFY_UPDATE_INSTRUCTIONS="Codify was installed with apt. Run ${UPDATE_COMMAND} to update it."
exec /usr/lib/codify/bin/codify "$@"
`;

type Manifest = { gz: string; sha256gz: string; version: string };

const { values } = parseArgs({
  options: {
    channel: { type: 'string' },
    'gpg-key': { type: 'string' },
    host: { default: HOST, type: 'string' },
    out: { type: 'string' },
    sha: { type: 'string' },
    version: { type: 'string' },
  },
});

if (!values.out || (!values.channel && !(values.version && values.sha))) {
  console.error('Usage: apt-repo.ts (--channel <stable> | --version <version> --sha <short sha>) --out <dir> [--gpg-key <key id>]');
  process.exit(1);
}

const out = path.resolve(values.out);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'codify-apt-'));

const hash = (algorithm: string, data: Buffer) => createHash(algorithm).update(data).digest('hex');

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`${url}: ${response.status} ${response.statusText}`);
  }

  return response;
}

async function fetchManifest(target: string): Promise<Manifest> {
  const url = values.channel
    ? `${values.host}/channels/${values.channel}/${BIN}-${target}-buildmanifest`
    : `${values.host}/versions/${values.version}/${values.sha}/${BIN}-v${values.version}-${values.sha}-${target}-buildmanifest`;
  return await (await fetchOk(url)).json() as Manifest;
}

/** Builds the .deb of one architecture and returns its Packages stanza */
async function buildDeb(arch: (typeof ARCHES)[number], manifest: Manifest): Promise<string> {
  const tarball = Buffer.from(await (await fetchOk(manifest.gz)).arrayBuffer());
  if (hash('sha256', tarball) !== manifest.sha256gz) {
    throw new Error(`${manifest.gz} doesn't match the sha256 of its buildmanifest`);
  }

  const root = path.join(tmp, arch.deb);
  mkdirSync(path.join(root, 'usr', 'lib'), { recursive: true });
  mkdirSync(path.join(root, 'usr', 'bin'), { recursive: true });
  mkdirSync(path.join(root, 'DEBIAN'), { recursive: true });

  const tarballFile = path.join(tmp, `${arch.target}.tar.gz`);
  writeFileSync(tarballFile, tarball);
  // The tarball holds codify/: it becomes /usr/lib/codify
  execFileSync('tar', ['-xzf', tarballFile, '-C', path.join(root, 'usr', 'lib'), '--no-same-owner']);
  // Windows launchers: never used on Linux
  rmSync(path.join(root, 'usr', 'lib', BIN, 'bin', `${BIN}.cmd`), { force: true });
  rmSync(path.join(root, 'usr', 'lib', BIN, 'bin', 'dev.cmd'), { force: true });

  writeFileSync(path.join(root, 'usr', 'bin', BIN), WRAPPER);
  chmodSync(path.join(root, 'usr', 'bin', BIN), 0o755);

  const installedSize = execFileSync('du', ['-sk', path.join(root, 'usr')]).toString().split(/\s/)[0];
  const control = [
    `Package: ${BIN}`,
    `Version: ${manifest.version}`,
    `Architecture: ${arch.deb}`,
    `Maintainer: ${MAINTAINER}`,
    `Installed-Size: ${installedSize}`,
    'Section: utils',
    'Priority: optional',
    'Homepage: https://codifycli.com',
    'Description: Install packages, apps, settings and whole setups with one command',
    ' Codify installs developer tools the way their developers recommend, shows the plan',
    ' before running anything, and keeps a setup in a file you can apply on any machine.',
    '',
  ].join('\n');
  writeFileSync(path.join(root, 'DEBIAN', 'control'), control);

  const filename = `pool/${COMPONENT}/${BIN[0]}/${BIN}/${BIN}_${manifest.version}_${arch.deb}.deb`;
  mkdirSync(path.dirname(path.join(out, filename)), { recursive: true });
  execFileSync('dpkg-deb', ['-Zxz', '--root-owner-group', '--build', root, path.join(out, filename)], { stdio: 'ignore' });

  const deb = readFileSync(path.join(out, filename));
  return control.trimEnd() + '\n' + [
    `Filename: ${filename}`,
    `Size: ${deb.length}`,
    `MD5sum: ${hash('md5', deb)}`,
    `SHA1: ${hash('sha1', deb)}`,
    `SHA256: ${hash('sha256', deb)}`,
  ].join('\n') + '\n';
}

/** Writes an index under dists/<suite>/ and its by-hash copy; returns it for the Release file */
function writeIndex(relative: string, data: Buffer): { data: Buffer; relative: string } {
  const file = path.join(out, 'dists', SUITE, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
  const byHash = path.join(path.dirname(file), 'by-hash', 'SHA256', hash('sha256', data));
  mkdirSync(path.dirname(byHash), { recursive: true });
  writeFileSync(byHash, data);
  return { data, relative };
}

function gpg(args: string[]): void {
  const passphrase = process.env.GPG_PASSPHRASE;
  execFileSync('gpg', [
    '--batch', '--yes', '--local-user', values['gpg-key']!, '--digest-algo', 'SHA512',
    ...(passphrase ? ['--pinentry-mode', 'loopback', '--passphrase-fd', '0'] : []),
    ...args,
  ], { input: passphrase ?? '', stdio: ['pipe', 'ignore', 'inherit'] });
}

try {
  const manifests = await Promise.all(ARCHES.map(async (arch) => ({ arch, manifest: await fetchManifest(arch.target) })));
  const { version } = manifests[0].manifest;
  if (manifests.some(({ manifest }) => manifest.version !== version)) {
    throw new Error(`The Linux targets aren't all version ${version}`);
  }

  if (version.includes('-')) {
    throw new Error(`${version} is a prerelease: the apt repository only has stable releases`);
  }

  rmSync(path.join(out, 'dists'), { force: true, recursive: true });

  const indexes: { data: Buffer; relative: string }[] = [];
  for (const { arch, manifest } of manifests) {
    const stanza = Buffer.from(await buildDeb(arch, manifest));
    const dir = `${COMPONENT}/binary-${arch.deb}`;
    indexes.push(writeIndex(`${dir}/Packages`, stanza), writeIndex(`${dir}/Packages.gz`, gzipSync(stanza, { level: 9 })));
    console.error(`Built ${BIN} ${version} for ${arch.deb}`);
  }

  const sums = (algorithm: string) => indexes
    .map(({ data, relative }) => ` ${hash(algorithm, data)} ${String(data.length).padStart(8)} ${relative}`)
    .join('\n');
  const release = [
    'Origin: Codify',
    'Label: Codify',
    `Suite: ${SUITE}`,
    `Codename: ${SUITE}`,
    `Date: ${new Date().toUTCString()}`,
    `Architectures: ${ARCHES.map((a) => a.deb).join(' ')}`,
    `Components: ${COMPONENT}`,
    'Description: Codify CLI',
    'Acquire-By-Hash: yes',
    'MD5Sum:', sums('md5'),
    'SHA1:', sums('sha1'),
    'SHA256:', sums('sha256'),
    '',
  ].join('\n');
  const releaseFile = path.join(out, 'dists', SUITE, 'Release');
  writeFileSync(releaseFile, release);

  if (values['gpg-key']) {
    gpg(['--clearsign', '--output', path.join(out, 'dists', SUITE, 'InRelease'), releaseFile]);
    gpg(['--armor', '--detach-sign', '--output', `${releaseFile}.gpg`, releaseFile]);
    // Binary, as /etc/apt/keyrings/codify.gpg expects (an armored key only works there with a .asc name)
    writeFileSync(path.join(out, `${BIN}.gpg`), execFileSync('gpg', ['--export', values['gpg-key']!]));
    console.error(`Signed with ${values['gpg-key']}`);
  } else {
    console.error('Not signed (no --gpg-key): apt only accepts it with [trusted=yes]');
  }

  console.error(`Wrote the apt repository for ${version} to ${out}`);
} finally {
  rmSync(tmp, { force: true, recursive: true });
}


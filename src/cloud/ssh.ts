import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { config } from '../config.js';
import { LoginHelper } from '../connect/login-helper.js';

// `codify cloud ssh <run id>`: SSH into a cloud test machine (the dashboard's "Test in the cloud") from this terminal.
// The machine's sshd is only reachable through its https URL (`/ssh`, a websocket), so ssh runs with a ProxyCommand
// that is this CLI (`codify cloud ssh-proxy`). The API adds this machine's key and returns a token for that URL.

/** The token for the machine's /ssh, given to the ProxyCommand through the environment (never on a command line) */
export const SSH_TOKEN_ENV = 'CODIFY_CLOUD_SSH_TOKEN';

export type SshAccess = {
  url: string;
  token: string;
  user: string;
}

export const cloudSshDir = () => path.join(os.homedir(), '.codify', 'cloud-ssh');

/** The key used for every cloud machine, made the first time with ssh-keygen. Returns the public key. */
export async function ensureKey(dir = cloudSshDir()): Promise<{ privateKey: string; publicKey: string }> {
  const privateKey = path.join(dir, 'id_ed25519');
  const publicKeyPath = `${privateKey}.pub`;
  try {
    return { privateKey, publicKey: (await fs.readFile(publicKeyPath, 'utf8')).trim() };
  } catch {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'codify-cloud', '-f', privateKey]);
    return { privateKey, publicKey: (await fs.readFile(publicKeyPath, 'utf8')).trim() };
  }
}

export class CloudSshError extends Error {}

/** Asks the API to let this key in. Needs a login: the run must be the user's. */
export async function requestSshAccess(runId: string, publicKey: string): Promise<SshAccess> {
  const login = LoginHelper.get()?.credentials;
  if (!login) throw new CloudSshError('Log in first with `codify login`: cloud tests belong to your account.');

  const res = await fetch(`${config.apiUrl}/v1/cloud-tests/${encodeURIComponent(runId)}/ssh-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authorization: `Bearer ${login.accessToken}` },
    body: JSON.stringify({ publicKey }),
  });
  const json = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    throw new CloudSshError(typeof json.message === 'string' ? json.message : `The cloud test service answered ${res.status}.`);
  }

  return json as unknown as SshAccess;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", String.raw`'\''`)}'`;

/** The arguments of ssh: the key, a known_hosts of its own per run (every machine has new host keys) and the proxy */
export function sshArgs(runId: string, access: SshAccess, privateKey: string, cli: { node: string; entry: string }, dir = cloudSshDir()): string[] {
  const proxy = [cli.node, cli.entry, 'cloud', 'ssh-proxy', access.url].map(shellQuote).join(' ');
  return [
    '-i', privateKey,
    '-o', 'IdentitiesOnly=yes',
    '-o', `ProxyCommand=${proxy}`,
    '-o', `HostKeyAlias=codify-cloud-${runId}`,
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', `UserKnownHostsFile=${path.join(dir, 'known_hosts')}`,
    `${access.user}@codify-cloud`,
  ];
}

/** The machine's /ssh websocket for a URL */
export function sshWebsocketUrl(url: string): string {
  return `${url.replace(/^http/, 'ws').replace(/\/+$/, '')}/ssh`;
}

async function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', (error) => { reject(new CloudSshError(`${command} isn't installed: ${error.message}`)); });
    child.on('exit', (code) => { code === 0 ? resolve() : reject(new CloudSshError(`${command} exited with ${code}`)); });
  });
}

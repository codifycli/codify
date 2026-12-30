import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Paths the agent may never read, even though the tools are read-only: anything it reads is sent to the model
 * provider. Matched against the real path (symlinks resolved), relative to the home directory where applicable.
 */
const BLOCKED_HOME_PATHS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.config/gcloud',
  '.config/gh/hosts.yml',
  '.kube/config',
  '.docker/config.json',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.codify/credentials.json',
  '.codify/anonymous-session.json',
  'Library/Keychains',
  'Library/Cookies',
  '.password-store',
  // Windows: the GitHub CLI's token, Azure and gcloud credentials, DPAPI master keys, Credential Manager's stores,
  // browser profiles (cookies, saved passwords)
  'AppData/Roaming/GitHub CLI',
  'AppData/Roaming/gcloud',
  'AppData/Roaming/Microsoft/Protect',
  'AppData/Roaming/Microsoft/Credentials',
  'AppData/Local/Microsoft/Credentials',
  'AppData/Roaming/Microsoft/Crypto',
  'AppData/Roaming/Microsoft/Vault',
  'AppData/Local/Microsoft/Vault',
  'AppData/Local/Google/Chrome/User Data',
  'AppData/Local/Microsoft/Edge/User Data',
  'AppData/Roaming/Mozilla/Firefox/Profiles',
  'NTUSER.DAT',
];

const BLOCKED_BASENAME_PATTERNS = [
  /^\.env(\..*)?$/, // .env, .env.local, ...
  /^\.dev\.vars(\..*)?$/, // Cloudflare Workers' env file
  /^[\w-]+\.env$/i, // production.env, ...
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^\.?credentials(\.json)?$/i,
  /^secrets?\.(json|ya?ml|toml)$/i,
  // Credential Manager backups (Control Panel > Credential Manager > Back up credentials)
  /\.crd$/i,
  /^ntuser\.dat$/i,
];

const BLOCKED_ABSOLUTE_PATHS = ['/etc/shadow', '/etc/sudoers', '/etc/master.passwd'];

/** The registry hives with the password hashes and the machine's secrets */
function blockedWindowsPaths(env: NodeJS.ProcessEnv): string[] {
  const config = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'config');
  return ['SAM', 'SECURITY', 'SYSTEM'].map((hive) => path.win32.join(config, hive));
}

export class BlockedPathError extends Error {
  constructor(public readonly requestedPath: string) {
    super(`Access to ${requestedPath} is blocked: it may contain secrets.`);
  }
}

export function expandHome(p: string, platform = process.platform): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || (platform === 'win32' && p.startsWith('~\\'))) return path.join(os.homedir(), p.slice(2));
  return p;
}

export interface PathGuardOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
}

/** Windows paths compare without case (C:\Users\Me\.SSH is ~/.ssh) and with either slash */
export function isBlockedPath(absolutePath: string, options: PathGuardOptions = {}): boolean {
  const platform = options.platform ?? process.platform;
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const fold = (value: string) => (windows ? value.toLowerCase() : value);
  const normalized = fold(p.resolve(absolutePath));
  const home = fold(p.resolve(options.home ?? os.homedir()));
  const under = (child: string, parent: string) => child === parent || child.startsWith(parent + p.sep);

  const absolute = windows ? blockedWindowsPaths(options.env ?? process.env) : BLOCKED_ABSOLUTE_PATHS;
  if (absolute.some((blocked) => under(normalized, fold(p.normalize(blocked))))) {
    return true;
  }

  if (normalized.startsWith(home + p.sep)) {
    const relative = p.relative(home, normalized);
    if (BLOCKED_HOME_PATHS.some((blocked) => under(relative, fold(p.normalize(blocked))))) {
      return true;
    }
  }

  return BLOCKED_BASENAME_PATTERNS.some((pattern) => pattern.test(p.basename(normalized)));
}

/**
 * Resolve a user/agent supplied path to an absolute real path and refuse blocked ones. Symlinks are resolved so a
 * link pointing into ~/.ssh is blocked too. A path that doesn't exist is checked as given (the caller reports the
 * missing file).
 */
export async function resolveAllowedPath(requested: string): Promise<string> {
  const absolute = path.resolve(expandHome(requested));
  if (isBlockedPath(absolute)) {
    throw new BlockedPathError(requested);
  }

  const real = await fs.realpath(absolute).catch(() => absolute);
  if (isBlockedPath(real)) {
    throw new BlockedPathError(requested);
  }

  return real;
}

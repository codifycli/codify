import { spawn } from 'node:child_process';
import path from 'node:path';

import { ctx, SubProcessName } from '../events/context.js';
import { Plugin } from '../plugins/plugin.js';
import { PluginProcess } from '../plugins/plugin-process.js';
import type { TargetPlugins, TargetPluginsContext } from '../plugins/target-plugins.js';
import { Settings } from '../settings/settings.js';
import { killProcessTree, registerKillListeners } from '../utils/register-kill-listeners.js';
import { SudoUtils } from '../utils/sudo.js';
import { readChannel } from '../update/update-notice.js';
import {
  type DistroCodify,
  findCodify,
  installCodify,
  managedUpdateCommand,
  needsUpdate,
  updateCodify,
} from './codify-in-distro.js';
import { RelayClient, relayCommandRunner } from './relay-client.js';
import { WslExe } from './wsl-exe.js';

/** Asks the user before updating an install apt or Homebrew manages (the reporter's confirmation) */
export type ConfirmUpdate = (message: string) => Promise<boolean>;

/** `C:\Users\me\plugin.js` → `/mnt/c/Users/me/plugin.js` (local plugins declared in the config) */
export function windowsPathToWsl(windowsPath: string): string {
  const resolved = path.win32.resolve(windowsPath);
  const drive = /^([A-Za-z]):\\(.*)$/.exec(resolved);
  if (!drive) {
    return resolved.replaceAll('\\', '/');
  }

  return `/mnt/${drive[1].toLowerCase()}/${drive[2].replaceAll('\\', '/')}`;
}

/** The channel the host updates from: the WSL install follows it */
async function hostChannel(): Promise<string> {
  if (Settings.isSaved('channel')) return Settings.get('channel');
  const dataDir = path.join(process.env.LOCALAPPDATA ?? path.join(process.env.USERPROFILE ?? '', 'AppData', 'Local'), 'codify');
  return readChannel(dataDir);
}

/**
 * Makes sure the distro has a Codify at least as new as the host (docs/windows-support.md, "Installing Codify in the
 * distro"): an install the user made is used as it is, none is installed from the host's channel, an older one is
 * updated (`codify update`, or apt / Homebrew after asking). When the newest version it can get that way is still older
 * (a beta host, a stable distro), the host's channel is used: `codify update <channel>`, or an install of our own next to
 * apt's or Homebrew's, which only have stable versions.
 */
export async function ensureCodifyInDistro(distro: string, confirm: ConfirmUpdate): Promise<DistroCodify> {
  let info = await findCodify(distro);

  if (!info.path) {
    return installCodify(distro, info, await hostChannel());
  }

  if (!needsUpdate(info.version)) {
    return info;
  }

  if (info.kind === 'tarball') {
    await updateCodify(distro, info);
  } else {
    const command = managedUpdateCommand(info.kind!);
    const agreed = await confirm(`Codify in ${distro} (${info.version ?? 'unknown version'}) is older than this one and is managed by ${info.kind}. Update it with \`${command.shown}\`?`);
    if (!agreed) {
      throw new Error(`Codify in ${distro} is older than Codify on Windows. Update it inside ${distro} with \`${command.shown}\`, then run this again.`);
    }

    const result = await WslExe.run(['-d', distro, ...command.args], { timeoutMs: 600_000 });
    if (result.code !== 0) {
      throw new Error(`Couldn't update Codify in ${distro}: ${(result.stderr || result.stdout).trim()}`);
    }
  }

  info = await findCodify(distro);
  if (needsUpdate(info.version)) {
    const channel = await hostChannel();
    if (info.kind === 'tarball') {
      await updateCodify(distro, info, channel);
      info = await findCodify(distro);
    } else {
      info = await installCodify(distro, info, channel);
    }
  }

  if (needsUpdate(info.version)) {
    throw new Error(`Codify in ${distro} is still ${info.version ?? 'older'} after updating. Update it inside ${distro}, then run this again.`);
  }

  return info;
}

/** Starts `codify relay` in the distro through wsl.exe and connects to it */
export function startRelayProcess(distro: string, codifyPath: string): RelayClient {
  const child = spawn('wsl.exe', ['-d', distro, '--cd', '~', '-e', codifyPath, 'relay'], {
    env: { ...process.env, WSL_UTF8: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  // The relay's own messages (warnings from the plugin download): shown like plugin stderr
  child.stderr.on('data', (data: Buffer) => ctx.pluginStderr(`relay (${distro})`, data.toString('utf8')));

  let unregister: (() => void) | undefined;
  const kill = () => {
    unregister?.();
    unregister = undefined;
    // Closing stdin ends the relay, which kills its plugins. wsl.exe is ended too in case the distro hangs.
    child.stdin.end();
    killProcessTree(child, 'SIGKILL');
  };

  unregister = registerKillListeners(() => kill());
  return new RelayClient(child.stdout, child.stdin, kill, distro);
}

export type RelayConnector = (distro: string) => Promise<RelayClient>;

/**
 * The connector used on Windows: sets up Codify in the distro (a step of the progress view), starts the relay and waits
 * for it. Sudo passwords asked on the host are checked in the distro from then on.
 */
export function wslRelayConnector(confirm: ConfirmUpdate): RelayConnector {
  return async (distro) => {
    ctx.subprocessStarted(SubProcessName.SET_UP_WSL, distro);
    try {
      const info = await ensureCodifyInDistro(distro, confirm);
      const client = startRelayProcess(distro, info.path!);
      await client.waitReady();
      SudoUtils.useRemoteValidator((password) => client.validateSudo(password));
      return client;
    } finally {
      ctx.subprocessFinished(SubProcessName.SET_UP_WSL, distro);
    }
  };
}

/**
 * The plugins of a WSL distro (TargetPlugins): default plugins running inside it, started by its relay (one per
 * distro per run) and reached through it with the same messages as local plugins. Commands they ask the CLI to run go
 * back to the relay; the prompts (the sudo password) stay on the host.
 */
export class WslTargetPlugins implements TargetPlugins {
  private relay?: Promise<RelayClient>;
  private readonly plugins = new Map<string, Promise<Plugin>>();

  constructor(
    private readonly distro: string,
    private readonly context: TargetPluginsContext,
    private readonly connect: RelayConnector,
  ) {}

  get(pluginName: string): Promise<Plugin> {
    let plugin = this.plugins.get(pluginName);
    if (!plugin) {
      plugin = this.start(pluginName);
      // A failed start is tried again on the next use
      plugin.catch(() => this.plugins.delete(pluginName));
      this.plugins.set(pluginName, plugin);
    }

    return plugin;
  }

  dispose(): void {
    for (const plugin of this.plugins.values()) {
      plugin.then((p) => p.kill(), () => {});
    }

    this.plugins.clear();
    this.relay?.then((client) => client.close(), () => {});
    this.relay = undefined;
  }

  private async start(pluginName: string): Promise<Plugin> {
    if (!this.relay) {
      this.relay = this.connect(this.distro);
      this.relay.catch(() => { this.relay = undefined; });
    }

    const client = await this.relay;
    const spec = this.context.pluginSpec(pluginName) ?? 'latest';
    const isFile = spec.endsWith('.js') || spec.endsWith('.ts');
    const label = `${pluginName} (${this.distro})`;

    const plugin = new Plugin(pluginName, isFile ? '0.0.0' : spec, spec, async (secureMode) => {
      const channel = await client.startPlugin(pluginName, isFile ? { path: windowsPathToWsl(spec) } : { version: spec }, secureMode);
      channel.stdout.on('data', (data: string) => ctx.pluginStdout(label, data));
      channel.stderr.on('data', (data: string) => ctx.pluginStderr(label, data));
      return PluginProcess.attach(
        channel,
        pluginName,
        // The relay kills the plugin when it exits; a plugin isn't killed alone
        () => channel.markExited(null),
        { commandRunner: relayCommandRunner(client), label },
      );
    });

    await plugin.initialize(this.context.secureMode, this.context.verbosityLevel);
    return plugin;
  }
}

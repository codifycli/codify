import { Command } from '@oclif/core';
import os from 'node:os';

import { VERSION } from '../config.js';
import { Event, ctx } from '../events/context.js';
import { forkPlugin } from '../plugins/plugin-process.js';
import { PluginResolver } from '../plugins/resolver.js';
import type { RunningCommand } from '../plugins/running-command.js';
import { OsUtils } from '../utils/os-utils.js';
import { killProcessTree } from '../utils/register-kill-listeners.js';
import { spawnSafe } from '../utils/spawn.js';
import { SudoUtils } from '../utils/sudo.js';
import { RelayServer } from '../wsl/relay-server.js';
import { useWindowsBrowser } from '../wsl/windows-browser.js';

/**
 * The WSL side of Codify on a Windows host (docs/windows-support.md, section 2). The CLI on Windows starts it with
 * `wsl.exe -d <distro> --cd ~ -- codify relay` and talks to it over stdin and stdout (src/wsl/relay-protocol.ts). It
 * starts the plugins inside the distro, passes their messages, and runs the root and stdin commands they ask for.
 */
export default class Relay extends Command {
  static hidden = true;

  static summary = 'Serve the Codify CLI on a Windows host from inside WSL (internal).';

  static description = 'Started by Codify on Windows. Reads its protocol on stdin and answers on stdout, and exits when stdin closes.';

  async run(): Promise<void> {
    // stdout is the protocol: anything printed by mistake goes to stderr, which the host shows as plugin stderr
    console.log = console.error;
    console.info = console.error;
    // Logins of commands run here (gh auth login) open the Windows browser
    useWindowsBrowser();

    const server = new RelayServer(process.stdin, process.stdout, {
      async readyInfo() {
        return {
          arch: os.arch(),
          distro: process.env.WSL_DISTRO_NAME,
          os: OsUtils.getOs(),
          osRelease: await OsUtils.getOsRelease(),
          passwordlessSudo: await SudoUtils.isPasswordless(),
          version: VERSION,
        };
      },
      async resolvePlugin(name, spec) {
        const plugins = spec.path
          ? [await PluginResolver.resolveLocalPlugin(name, spec.path)]
          : await PluginResolver.resolveAll({ [name]: spec.version ?? 'latest' });
        return plugins[0].path;
      },
      forkPlugin,
      killPlugin: (child) => killProcessTree(child, 9),
      runCommand: (command, options, pluginName, password, terminal) => spawnSafe(command, options, pluginName, password, terminal),
      watchCommands(listener) {
        const onStarted = (command: RunningCommand) => listener(command);
        ctx.on(Event.COMMAND_STARTED, onStarted);
        return () => ctx.off(Event.COMMAND_STARTED, onStarted);
      },
      async validateSudo(password) {
        const valid = await SudoUtils.validate(password);
        if (valid) await SudoUtils.invalidate();
        return valid;
      },
    });

    await server.serve();
    process.exit(0);
  }
}

import { Command, Flags } from '@oclif/core';
import { OutputFlags } from '@oclif/core/interfaces';
import { chalk } from '../ui/palette.js';
import { CommandRequestData, PressKeyToContinueRequestData } from '@codifycli/schemas';

import { LoginHelper } from '../connect/login-helper.js';
import { ctx, Event } from '../events/context.js';
import { takeRunChannelAddress } from '../run/run-address.js';
import { RunChannel } from '../run/run-channel.js';
import { LoginOrchestrator } from '../orchestrators/login.js';
import { Settings } from '../settings/settings.js';
import { type CommandOutcome, RunStats, flagNamesFromArgv } from '../telemetry/run-stats.js';
import { telemetry } from '../telemetry/telemetry.js';
import { DashboardReporter } from '../ui/reporters/dashboard-reporter.js';
import { Reporter, ReporterFactory, ReporterType } from '../ui/reporters/reporter.js';
import { enableDebug, isDebugEnabled } from '../utils/debug.js';
import { OsUtils } from '../utils/os-utils.js';
import { localCommandRunner } from '../utils/spawn.js';
import type { CommandRunner } from '../plugins/plugin-process.js';
import { SudoUtils } from '../utils/sudo.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { NothingSelectedError, PluginError, prettyPrintError, ShellValidationError } from './errors.js';
import { MissingParametersResolver } from './resolve-missing-parameters.js';

/** --path, for the commands that read a codify file. `description` says what it is for that command. */
export const pathFlag = (description = 'The codify file or folder to use, same as FILE.') => Flags.string({ char: 'p', description });

/** --path on commands that take no codify file: hidden, only accepted to explain that (people pass it out of habit) */
export const rejectedPathFlag = Flags.string({ char: 'p', hidden: true });

export abstract class BaseCommand extends Command {
  static baseFlags = {
    'debug': Flags.boolean({
      description: 'Print debug logs.'
    }),
    'output': Flags.option({
      char: 'o',
      options: ['plain', 'default', 'json'],
      description: 'How to show output: default, plain (plain text, the default outside a terminal) or json (for scripts).',
    })(),
  }

  protected reporter!: Reporter;
  private startedAt = performance.now();
  private telemetrySent = false;

  public async init(): Promise<void> {
    await super.init();

    const { flags } = await this.parse({
      flags: this.ctor.flags,
      baseFlags: (super.ctor as typeof BaseCommand).baseFlags,
      strict: false,
    });

    // Also enables the debug logs of plugins (they inherit process.env.DEBUG)
    if (isDebugEnabled('codify') || flags.debug) {
      enableDebug('*');
    }

    // Set before the first progress event (the plugin manager sets it again from the same flags)
    if (flags.debug || (flags as { verbose?: boolean }).verbose || Settings.get('command-output') === 'verbose') {
      VerbosityLevel.set(3);
    }

    // Started from the dashboard with its own UI: the page shows the run and answers its prompts (run protocol)
    const runAddress = takeRunChannelAddress();
    this.reporter = runAddress
      ? new DashboardReporter(
        await RunChannel.connect(runAddress),
        { command: this.id ?? 'unknown', version: this.config.version },
        () => { this.catch(new NothingSelectedError('Cancelled.')); },
      )
      : this.createReporter(this.getReporterType(flags));

    let cachedSudoPassword: string | null = flags.sudoPassword ?? null;
    // --secure, or the "Ask every time" setting: the sudo password is never cached
    const askSudoEveryTime = flags.secure || Settings.get('sudo-password') === 'every-time';

    // Secure mode never caches the sudo password, so no cache is registered with the reporter
    if (this.reporter.onSudoPasswordSubmitted && !askSudoEveryTime) {
      if (cachedSudoPassword !== null) {
        this.reporter.setSudoPasswordCached?.();
      }

      this.reporter.onSudoPasswordSubmitted(async (password: string) => {
        const isValid = await SudoUtils.validate(password);
        if (isValid) {
          cachedSudoPassword = password;
        }
        return isValid;
      });
    }

    if (flags.secure) {
      console.log(chalk.blue('Running Codify in secure mode. Sudo will be prompted every time'));
    }

    ctx.on(Event.COMMAND_REQUEST, async (pluginName: string, data: CommandRequestData, runner?: CommandRunner) => {
      let rawMode = false;
      // Plugins in WSL (Windows hosts): the relay runs the command in the distro, with the password asked here
      const commands = runner ?? localCommandRunner;
      try {
        let password = undefined;
        // Nothing to ask when Codify runs as root or sudo doesn't need a password (spawnSafe runs it without one).
        // Windows hosts have no sudo password of their own: root commands there go to the elevated helper (UAC).
        const needsPassword = (data.options.requiresRoot || data.options.requiresSudoAskpass)
          && !(runner === undefined && OsUtils.isWindows())
          && !(await commands.isPasswordless());
        if (needsPassword) {
          if (askSudoEveryTime || cachedSudoPassword === null) {
            password = (await this.reporter.promptSudo(pluginName, data))
          } else {
            password = cachedSudoPassword
          }
        }

        if (data.options.stdin) {
          console.log(chalk.bgBlue.bold(' Your input may be needed '));
          rawMode = true;
          await this.reporter.setRawMode();
        }

        const result = await commands.run(data.command, data.options, pluginName, password)

        // Take the terminal back before answering: the plugin goes on as soon as it has the answer, and its next request
        // (a sudo prompt) must not be shown while the terminal is still handed over, or be replaced by the progress
        // view once it is taken back
        if (rawMode) {
          rawMode = false;
          await this.reporter.disableRawMode();
        }

        ctx.commandRequestCompleted(pluginName, result);

        // This listener is outside of the base-command callstack. We have to manually catch the error.
      } catch (error) {
        this.catch(error as Error);
      } finally {
        // Always disable raw mode after
        if (rawMode) {
          await this.reporter.disableRawMode();
        }
      }
    });

    ctx.on(Event.PRESS_KEY_TO_CONTINUE_REQUEST, async (pluginName: string, data: PressKeyToContinueRequestData) => {
      await this.reporter.promptPressKeyToContinue(data.promptMessage)
      ctx.pressKeyToContinueCompleted(pluginName)
    })

    ctx.on(Event.CODIFY_LOGIN_CREDENTIALS_REQUEST, async (pluginName: string) => {
      // `default (Ubuntu)`: the default plugin running in WSL
      if (pluginName.split(' ')[0] !== 'default') {
        throw new Error(`Only the default plugin can request Codify credentials. Instead received ${pluginName}`);
      }

      if (LoginHelper.get()?.isLoggedIn) {
        const credentials = LoginHelper.get()?.credentials?.accessToken;
        if (!credentials) {
          throw new Error('Unable to retrieve Codify credentials for user...');
        }

        ctx.codifyLoginCompleted(pluginName, credentials);
      } else {
        ctx.log('User is not currently logged. Attempt to Login to Codify...');
        await LoginOrchestrator.run();

        if (LoginHelper.get()?.isLoggedIn) {
          const credentials = LoginHelper.get()?.credentials?.accessToken;
          if (!credentials) {
            throw new Error('Unable to retrieve Codify credentials for user...');
          }

          ctx.codifyLoginCompleted(pluginName, credentials);
        } else {
          throw new Error('Unable to login...')
        }
      }
    })

    await LoginHelper.load();
    // Runs started from the dashboard: saved variables and secrets resolve as the person signed in there
    const { accessToken } = await MissingParametersResolver.readValuesFile().catch(() => ({ accessToken: undefined }));
    if (accessToken) {
      await LoginHelper.useRunLogin(accessToken);
    }

    RunStats.reset();
    telemetry.start(this.id ?? 'unknown', { outputMode: flags.output ?? (process.stdin.isTTY ? 'default' : 'plain') });
    if (process.platform === 'linux') {
      telemetry.setDistro(await OsUtils.getLinuxDistro().catch(() => undefined));
    }

    // Sent in the background: the command doesn't wait for it, and trackCompleted() waits for it before exiting.
    // Also counts runs that never complete (Ctrl+C, crashes, long running commands like connect and prompt).
    telemetry.track('command_started', { flags_used: this.flagsUsed() });
    void telemetry.flush();

    // Catch any un-caught exceptions
    process.on('uncaughtException', (error) => {
      console.log('Caught exception')
      this.catch(error);
    })
  }

  /** Commands that host their own UI (`codify prompt`) override this to supply an embedded reporter */
  protected createReporter(type: ReporterType): Reporter {
    return ReporterFactory.create(type);
  }

  exit(code: number): never {
    this.reporter.hide();

    process.exit(code);
  }

  /**
   * Sends `command_completed` (and the events queued during the command). Call before exiting. Never throws and gives
   * up after a few seconds.
   */
  protected async trackCompleted(outcome: CommandOutcome, error?: unknown): Promise<void> {
    if (this.telemetrySent) return;
    this.telemetrySent = true;
    await this.reporter?.finish?.(outcome);

    RunStats.commandCompleted(outcome, {
      durationMs: performance.now() - this.startedAt,
      error,
      flagsUsed: this.flagsUsed(),
    });
    await telemetry.flush();
  }

  private flagsUsed(): string[] {
    return flagNamesFromArgv(this.argv, { ...this.ctor.baseFlags, ...this.ctor.flags } as never);
  }

  protected async catch(err: Error): Promise<void> {
    // The user cancelled a prompt (Ctrl+C in a form, nothing picked): not an error
    if (err instanceof NothingSelectedError) {
      await this.reporter?.hide();
      console.log(err.message);
      await this.trackCompleted('cancelled');
      process.exit(0);
    }

    // Shown before the run is reported as over
    if (this.reporter?.displayError) {
      await this.reporter.displayError(err);
      await this.trackCompleted('failed', err);
      process.exit(1);
    }

    await this.trackCompleted('failed', err);

    if (err instanceof PluginError && this.reporter) {
      await this.reporter.displayPluginError(err);
      process.exit(1);
    }

    prettyPrintError(err);

    // Shell startup problems are hard to track down: offer the agent (loaded only then, it's a large chunk)
    if (err instanceof ShellValidationError && this.reporter) {
      const { DiagnoseOffer } = await import('../diagnose/diagnose-offer.js');
      await DiagnoseOffer.runForShellError(err, this.id ?? 'apply', this.reporter)
        .catch((error) => ctx.debug(`Unable to offer a diagnosis: ${error}`));
    }

    process.exit(1);
  }

  private getReporterType(flags: OutputFlags<any>): ReporterType {
    if (flags.output) {
      switch (flags.output) {
        case 'debug': {
          return ReporterType.DEBUG;
        }

        case 'json': {
          return ReporterType.JSON;
        }

        case 'plain': {
          return ReporterType.PLAIN;
        }

        case 'default': {
          return ReporterType.DEFAULT;
        }
      }
    }

    if (!process.stdin.isTTY) console.log('Running in non-TTY shell. Defaulting to plain output.')

    return !process.stdin.isTTY ? ReporterType.PLAIN : ReporterType.DEFAULT;
  }
}

import { ErrorObject } from 'ajv';
import { chalk } from '../ui/palette.js';
import { PluginErrorData } from '@codifycli/schemas';

import { ResourceConfig } from '../entities/resource-config.js';
import { SourceMapCache } from '../parser/source-maps.js';
import { formatAjvErrors } from '../utils/ajv.js';
import { RemoveErrorMethods } from './types.js';
import { SecretRedactor } from '../utils/secret-redactor.js';

/** How long the shell check waits. Slow but healthy shells (oh-my-zsh, nvm, conda, ...) can take more than 10s to start */
export const SHELL_VALIDATION_TIMEOUT_MS = 30_000;

export abstract class CodifyError extends Error {
  abstract formattedMessage(): string
}

export class InternalError extends CodifyError {
  name = 'InternalError'

  formattedMessage(): string {
    return `Internal error: ${this.message}`;
  }
}

export class AjvValidationError extends CodifyError {
  validationErrors: ErrorObject[];
  sourceMapKey?: string;
  sourceMaps?: SourceMapCache;
  
  constructor(
    message: string,
    validationErrors: ErrorObject[],
    sourceMapKey?: string,
    sourceMaps?: SourceMapCache,
  ) {
    super(message);
    this.validationErrors = validationErrors;
    this.sourceMapKey = sourceMapKey;
    this.sourceMaps = sourceMaps;
  }

  formattedMessage(): string {
    let errorMessage = `Validation error: ${this.message}.\n\n`;
    errorMessage += formatAjvErrors(this.validationErrors, this.sourceMapKey, this.sourceMaps)
    return errorMessage;
  }
}

export type PluginValidationErrorParams = Array<{
  customErrorMessage?: string,
  resource: ResourceConfig,
  schemaErrors: ErrorObject[],
}>

export class PluginValidationError extends CodifyError {
  resourceErrors: PluginValidationErrorParams
  sourceMaps?: SourceMapCache

  constructor(
    params: PluginValidationErrorParams,
    sourceMaps?: SourceMapCache,
  ) {
    super('Validation error: the following parameters are not supported.\n\n');
    this.resourceErrors = params
    this.sourceMaps = sourceMaps;
  }

  formattedMessage(): string {
    let errorMessage = `${this.message}`;

    for (const resourceError of this.resourceErrors) {
      const { customErrorMessage, resource, schemaErrors } = resourceError;

      errorMessage += `Resource "${resource.id}" has invalid parameters.\n`
      errorMessage += formatAjvErrors(schemaErrors, resource.sourceMapKey, this.sourceMaps)

      if (customErrorMessage) {
        let childMessage = `${schemaErrors.length + 1}. ${customErrorMessage}\n`

        if (resource.sourceMapKey && this.sourceMaps) {
          childMessage += `${this.sourceMaps.getCodeSnippet(resource.sourceMapKey)}\n`;
        }

        errorMessage += childMessage.split(/\n/)
          .map((l) => `  ${l}`)
          .join('\n')
      }
    }

    return errorMessage;
  }
}

export class TypeNotFoundError extends CodifyError {
  invalidConfigs: ResourceConfig[];
  sourceMaps?: SourceMapCache;

  constructor(invalidConfigs: ResourceConfig[], sourceMaps?: SourceMapCache) {
    super('Validation error: invalid type found. Resource type was not found in any plugins.')

    this.invalidConfigs = invalidConfigs;
    this.sourceMaps = sourceMaps;
  }

  formattedMessage(): string {
    let errorMessage = `${this.message}\n\n`

    for (const invalidConfig of this.invalidConfigs) {
      if (!invalidConfig.sourceMapKey || !this.sourceMaps) {
        errorMessage += `type ${invalidConfig.type} is not valid.`
        continue;
      }

      const codeSnippet = this.sourceMaps?.getCodeSnippet(SourceMapCache.combineKeys(invalidConfig.sourceMapKey!, 'type'))
      errorMessage += `Type "${invalidConfig.type}" is not valid\n${codeSnippet}`
    }

    return errorMessage;
  }
}

export class OperatingSystemNotSupportedError extends CodifyError {
  invalidConfigs: ResourceConfig[];
  sourceMaps?: SourceMapCache;

  constructor(invalidConfigs: ResourceConfig[], sourceMaps?: SourceMapCache) {
    super('Validation error: invalid operating system found. Resource type is not supported on this operating system.')

    this.invalidConfigs = invalidConfigs;
    this.sourceMaps = sourceMaps;
  }

  formattedMessage(): string {
    let errorMessage = `${this.message}\n\n`

    for (const invalidConfig of this.invalidConfigs) {
      if (!invalidConfig.sourceMapKey || !this.sourceMaps) {
        errorMessage += `type ${invalidConfig.type} is not valid.`
        continue;
      }

      const codeSnippet = this.sourceMaps?.getCodeSnippet(SourceMapCache.combineKeys(invalidConfig.sourceMapKey!, 'type'))
      errorMessage += `Type "${invalidConfig.type}" is not valid\n${codeSnippet}`
    }

    return errorMessage;
  }
}

export class LinuxDistroNotSupportedError extends CodifyError {
  invalidConfigs: ResourceConfig[];
  sourceMaps?: SourceMapCache;

  constructor(invalidConfigs: ResourceConfig[], sourceMaps?: SourceMapCache) {
    super('Validation error: invalid Linux distribution found. Resource type is not supported on this Linux distribution.')

    this.invalidConfigs = invalidConfigs;
    this.sourceMaps = sourceMaps;
  }

  formattedMessage(): string {
    let errorMessage = `${this.message}\n\n`

    for (const invalidConfig of this.invalidConfigs) {
      if (!invalidConfig.sourceMapKey || !this.sourceMaps) {
        errorMessage += `type ${invalidConfig.type} is not valid.`
        continue;
      }

      const codeSnippet = this.sourceMaps?.getCodeSnippet(SourceMapCache.combineKeys(invalidConfig.sourceMapKey!, 'type'))
      errorMessage += `Type "${invalidConfig.type}" is not valid\n${codeSnippet}`
    }

    return errorMessage;
  }
}


export class InvalidResourceError extends Error {
  name = 'InvalidResourceError'

  message!: string;
  fileName!: string;
  resourceDefinition!: string;

  constructor(props: RemoveErrorMethods<InvalidResourceError>) {
    super(props.message)
    Object.assign(this, props);
  }
}

export class SyntaxError extends CodifyError {
  name = 'JsonFileParseError'
  fileName!: string;

  constructor(props: RemoveErrorMethods<SyntaxError>) {
    super(props.message)
    Object.assign(this, props);
  }

  formattedMessage(): string {
    return `Syntax error: found in ${this.fileName}: ${this.message}`
  }
}

export class UnauthorizedError extends CodifyError {
  name = 'UnauthorizedError'
  requestName?: string

  constructor(props: Omit<RemoveErrorMethods<UnauthorizedError>, 'message'>) {
    super(`Unauthorized request to Codify. ${props.requestName ?? ''}`)
    Object.assign(this, props);
  }

  formattedMessage(): string {
    return this.message
  }
}

export class SpawnError extends CodifyError {
  name = 'SpawnError'
  command: string;
  exitCode: number;
  data: string;

  constructor(command: string, exitCode: number, data: string) {
    super(`Command "${command}" failed with exit code ${exitCode}`)
    this.command = command;
    this.exitCode = exitCode;
    this.data = data;
  }

  formattedMessage(): string {
    return `Spawn error: ${this.message}\n\n${this.data}`
  }
}

export class PluginError extends CodifyError {
  name = 'PluginError';
  pluginName: string;
  resourceType: string;
  errorData: PluginErrorData;
  /** The last lines of output of the resource apply that failed, with the commands it ran (set by PluginManager.apply) */
  logs: string[] = [];

  constructor(pluginName: string, resourceType: string, errorData: PluginErrorData) {
    // Errors from plugins can contain the values of secrets: they are masked wherever the error is shown
    const message = SecretRedactor.redact(errorData.message);
    super(message);
    this.pluginName = pluginName;
    this.resourceType = resourceType;
    this.errorData = { ...errorData, message, data: SecretRedactor.redactValue(errorData.data) };
  }

  formattedMessage(): string {
    return this.message;
  }
}

export class ShellValidationError extends CodifyError {
  name = 'ShellValidationError';
  timedOut: boolean;
  capturedOutput: string;
  rcFiles: string[];
  readonly timeoutSeconds = SHELL_VALIDATION_TIMEOUT_MS / 1000;

  constructor(timedOut: boolean, capturedOutput: string, rcFiles: string[]) {
    super(timedOut
      ? 'Shell initialization timed out — a shell rc file may be waiting for input'
      : 'Shell initialization produced unexpected output'
    );
    this.timedOut = timedOut;
    this.capturedOutput = capturedOutput;
    this.rcFiles = rcFiles;
  }

  /** Advice for oh-my-zsh's update check, shown when its output was captured. */
  private ohMyZshHint(): string[] {
    if (!this.capturedOutput.includes('[oh-my-zsh]') && !this.capturedOutput.includes('Updating Oh My Zsh')) {
      return [];
    }

    return [
      '',
      chalk.bold('This looks like the oh-my-zsh update check.'),
      'Codify turns it off with DISABLE_AUTO_UPDATE=true, but a `zstyle \':omz:update\' mode ...` line in your .zshrc overrides that.',
      chalk.bold('Turn the check off for Codify by adding this line before `source $ZSH/oh-my-zsh.sh`:'),
      chalk.white('  [[ "$TERM_PROGRAM" == "codify" ]] && zstyle \':omz:update\' mode disabled'),
    ];
  }

  formattedMessage(): string {
    const rcFileList = this.rcFiles.map((f) => chalk.white(`  • ${f}`)).join('\n');
    const indentedOutput = (text: string) => (text || '(none)')
      .split('\n')
      .map((l) => chalk.red('│ ') + chalk.white(l))
      .join('\n');

    if (this.timedOut) {
      return [
        chalk.bold(`Shell Validation Error: Shell timed out after ${SHELL_VALIDATION_TIMEOUT_MS / 1000} seconds`),
        '',
        'Something in your shell initialization is waiting for interactive input',
        chalk.white('(e.g. a password prompt, a `read` call, or an SSH key passphrase)'),
        '',
        chalk.white('Codify sources your interactive shell to install tools exactly as you would.') +
          ' A shell that hangs on startup will prevent Codify from running.',
        '',
        chalk.bold('Output captured before timeout:'),
        indentedOutput(this.capturedOutput),
        '',
        chalk.bold('Check the following shell rc files for interactive prompts:'),
        rcFileList,
        ...this.ohMyZshHint(),
      ].join('\n');
    }

    return [
      chalk.bold('Shell Validation Error: Unexpected output detected on shell startup'),
      '',
      chalk.bold('Unexpected output:'),
      indentedOutput(this.capturedOutput),
      '',
      'Your shell initialization is printing extra output',
      chalk.white('(e.g. a greeting, banner, or debug message)'),
      chalk.white('Codify sources your interactive shell to install tools exactly as you would.') +
        ' Any extra output from your rc files will break plugin commands that parse shell output.',
      '',
      chalk.bold('Check the following rc files and wrap output-producing lines in an interactive guard:'),
      rcFileList,
      '',
      chalk.bold('Example fix for .zshrc / .bashrc:'),
      chalk.white('  if [[ "$TERM_PROGRAM" != "codify" ]]; then'),
      chalk.white('    echo "your greeting here"  # skipped when Codify sources your shell'),
      chalk.white('  fi'),
      ...this.ohMyZshHint(),
    ].join('\n');
  }
}

export function prettyPrintError(error: unknown): void {
  // The values of secrets are never printed
  if (error instanceof CodifyError) {
    return console.error(chalk.red(SecretRedactor.redact(error.formattedMessage())));
  }

  if (error instanceof Error) {
    return console.error(chalk.red(SecretRedactor.redact(error.message)));
  }

  console.error(chalk.red(SecretRedactor.redact(String(error))));
}

/**
 * Thrown when Codify can't find a config to run. Includes usage help listing the different
 * ways a config can be specified.
 */
export class NoCodifyFilesError extends CodifyError {
  name = 'NoCodifyFilesError'

  /**
   * `location` isn't a file, directory or document id. `isName`: it doesn't look like a path, so it is most likely a
   * tool or a template (installed with `codify install`).
   */
  static notFound(location: string, isName = false): NoCodifyFilesError {
    const error = new NoCodifyFilesError(`No codify file or directory found at "${location}"`);
    error.installHint = isName ? location : undefined;
    return error;
  }

  /** `name` isn't a resource type or template (`codify install`). */
  static targetNotFound(name: string, suggestion?: string): NoCodifyFilesError {
    const error = new NoCodifyFilesError(`No resource type or template named "${name}"${suggestion ? `. Did you mean "${suggestion}"?` : ''}`);
    error.isInstallTarget = true;
    return error;
  }

  /** `dir` exists but doesn't contain any codify files. */
  static emptyDir(dir: string): NoCodifyFilesError {
    return new NoCodifyFilesError(`No codify files found in ${dir}`);
  }

  // A name passed to a command that takes files: `codify install <name>` is probably what the user meant
  installHint?: string;
  // A name passed to `codify install`: the usage of install, not of apply
  isInstallTarget = false;

  formattedMessage(): string {
    if (this.isInstallTarget) {
      return `${this.message}\n\n${chalk.white(`Run ${chalk.bold('codify browse')} to see what you can install.`)}`;
    }

    const usage = [
      'Codify looks for files named *codify.jsonc, *codify.json, *codify.json5 or *codify.yaml.',
      '',
      'Apply a codify file:',
      `  ${chalk.bold('codify apply')}                    The codify file in the current directory`,
      `  ${chalk.bold('codify apply ./path/to/file')}     A specific file or directory`,
      `  ${chalk.bold('codify apply <document id>')}      A setup from the Codify dashboard (requires login)`,
      '',
      'Install and remove tools and templates:',
      `  ${chalk.bold('codify install <name>')}           ex: codify install nvm, codify install @codify/python-data`,
      `  ${chalk.bold('codify browse')}                   Browse what you can install`,
      `  ${chalk.bold('codify uninstall <name>')}         Remove a tool or a template`,
      '',
      `Run ${chalk.bold('codify init')} to generate a codify file from your current machine.`,
    ].join('\n');

    const hint = this.installHint
      ? `\n\n${chalk.white(`To install "${this.installHint}", run: ${chalk.bold(`codify install ${this.installHint}`)}`)}`
      : '';
    return `${this.message}${hint}\n\n${chalk.white(usage)}`;
  }
}

/** The arguments of `codify install` can't be used (ex: a codify file, an unknown --resource type). */
export class InvalidTargetsError extends CodifyError {
  name = 'InvalidTargetsError'

  formattedMessage(): string {
    return this.message;
  }
}

/** The user closed the browser of `codify browse` / `codify install` without picking anything */
export class NothingSelectedError extends CodifyError {
  name = 'NothingSelectedError'

  constructor(message = 'Nothing selected.') {
    super(message);
  }

  formattedMessage(): string {
    return this.message;
  }
}

export class TemplateError extends CodifyError {
  name = 'TemplateError'
  templateSource: string;

  constructor(templateSource: string, message: string) {
    super(message);
    this.templateSource = templateSource;
  }

  formattedMessage(): string {
    return `Template error (${this.templateSource}): ${this.message}`;
  }
}

/** An invalid variable declaration, reference, condition or value. */
export class VariableError extends CodifyError {
  name = 'VariableError'
  // Where the error is. Ex: 'codify.jsonc' or 'template @codify/astro-blog'
  location: string;

  constructor(location: string, message: string) {
    super(message);
    this.location = location;
  }

  formattedMessage(): string {
    return `Variable error (${this.location}): ${this.message}`;
  }
}

export class SecretsDeclinedError extends CodifyError {
  name = 'SecretsDeclinedError'

  constructor() {
    super('The secrets used by this config were not approved. Nothing was changed.');
  }

  formattedMessage(): string {
    return this.message;
  }
}

export class TemplateCommandsDeclinedError extends CodifyError {
  name = 'TemplateCommandsDeclinedError'

  constructor() {
    super('Commands from templates were not approved. Nothing was changed.');
  }

  formattedMessage(): string {
    return this.message;
  }
}

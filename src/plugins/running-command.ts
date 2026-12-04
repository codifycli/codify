/** A command run for a plugin: by the plugin itself (command_started) or by the CLI (sudo / stdin commands, spawn.ts) */
export interface RunningCommand {
  /** Unique in the CLI (plugin ids are prefixed with the plugin name) */
  key: string;
  command: string;
  cwd?: string;
  pluginName: string;
  requiresRoot?: boolean;
  startedAt: number;
  /** The command already has the terminal (`stdin: true`): the user is interacting with it */
  hasTerminal?: boolean;
  /** Writes to the command's stdin. Undefined when the command has no stdin */
  write?(data: string): void;
  /** Stops the command. Undefined when it can't be stopped on its own */
  stop?(): void;
}

export function formatRunningCommand(command: Pick<RunningCommand, 'command' | 'cwd' | 'requiresRoot'>): string {
  return `Running command: ${command.requiresRoot ? 'sudo ' : ''}${command.command}${command.cwd ? ` (${command.cwd})` : ''}`;
}

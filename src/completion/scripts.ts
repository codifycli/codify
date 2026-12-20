import type { Command } from '@oclif/core';

/**
 * Shell completion scripts for zsh, bash and fish. They are generated from the CLI's commands when completion is
 * installed (and again after an update), and only read local files when the user presses Tab: the lists of resource
 * types and templates are cached text files (lists.ts), so completion never starts Node or uses the network.
 */

/** Commands whose arguments are resource types and template names */
export const TARGET_COMMANDS = new Set(['install', 'run', 'uninstall']);

/** Arguments and flags that take a file or folder */
const FILE_NAMES = new Set(['file', 'path', 'pathArgs']);

export type CompletionFlag = {
  char?: string;
  description: string;
  name: string;
  /** Values the flag takes (ex: --output plain|default|json) */
  options?: string[];
  takesFile: boolean;
  takesValue: boolean;
}

export type CompletionArg = {
  kind: 'files' | 'none' | 'options' | 'targets';
  name: string;
  options?: string[];
}

export type CompletionCommand = {
  args: CompletionArg[];
  description: string;
  flags: CompletionFlag[];
  name: string;
}

/** Where a script reads the cached lists of resource types and templates (one `name<TAB>description` per line) */
export type CompletionLists = {
  resources: string;
  templates: string;
}

/** The first line of a description, without characters that would break a shell string */
function oneLine(text: string | undefined, max = 80): string {
  const line = (text ?? '').split('\n').find((l) => l.trim())?.trim() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = line.replaceAll(/[\u0000-\u001F\u007F]/g, ' ').replaceAll(/\u001B\[[\d;]*m/g, '');
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** The commands as completion sees them: visible ones and their aliases, top level only, each once */
export function completionModel(commands: Command.Loadable[]): CompletionCommand[] {
  const byName = new Map<string, CompletionCommand>();
  for (const command of commands) {
    if (command.hidden || command.id.includes(':')) continue;

    const flags = Object.values(command.flags ?? {})
      .filter((flag) => !flag.hidden)
      .map((flag): CompletionFlag => ({
        char: flag.char,
        description: oneLine(flag.summary ?? flag.description),
        name: flag.name,
        options: flag.type === 'option' && flag.options ? [...flag.options] : undefined,
        takesFile: FILE_NAMES.has(flag.name),
        takesValue: flag.type === 'option',
      }));

    const args = Object.values(command.args ?? {}).map((arg): CompletionArg => {
      if (TARGET_COMMANDS.has(command.id)) return { kind: 'targets', name: arg.name };
      if (arg.options) return { kind: 'options', name: arg.name, options: [...arg.options] };
      if (FILE_NAMES.has(arg.name)) return { kind: 'files', name: arg.name };
      return { kind: 'none', name: arg.name };
    });

    const description = oneLine(command.summary ?? command.description);
    for (const name of [command.id, ...(command.aliases ?? [])]) {
      if (name.includes(':') || byName.has(name)) continue;
      const isTargets = TARGET_COMMANDS.has(name) && args.length > 0;
      byName.set(name, {
        args: isTargets ? [{ kind: 'targets', name: args[0].name }] : args,
        description,
        flags,
        name,
      });
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A single-quoted shell string (zsh and bash) */
function sq(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function header(version: string): string {
  return `# codify completion v${version}. Written by codify completion --install and rewritten after updates: don't edit.`;
}

/** The version a generated script was written by, from its first lines. Null when the file has no header. */
export function scriptVersion(script: string): string | undefined {
  return (/# codify completion v(\S+?)\.\s/.exec(script))?.[1];
}

export function zshScript(commands: CompletionCommand[], lists: CompletionLists, version: string): string {
  const bracket = (text: string) => text.replaceAll('[', '(').replaceAll(']', ')');
  const flagSpecs = (command: CompletionCommand) => command.flags.map((flag) => {
    const description = `[${bracket(flag.description)}]`;
    const action = flag.takesFile ? ':file:_files' : (flag.options ? `:${flag.name}:(${flag.options.join(' ')})` : (flag.takesValue ? `:${flag.name}: ` : ''));
    const long = `--${flag.name}${flag.takesValue ? '=' : ''}`;
    if (!flag.char) return sq(`${long}${description}${action}`);
    const short = `-${flag.char}${flag.takesValue ? '+' : ''}`;
    return `${sq(`(-${flag.char} --${flag.name})`)}{${short},${long}}${sq(`${description}${action}`)}`;
  });

  const argSpecs = (command: CompletionCommand) => command.args.flatMap((arg, index) => {
    switch (arg.kind) {
      case 'files': {
        return [sq(`${index + 1}:${arg.name}:_files`)];
      }

      case 'options': {
        return [sq(`${index + 1}:${arg.name}:(${arg.options!.join(' ')})`)];
      }

      case 'targets': {
        return [sq('*:target:_codify_targets')];
      }

      default: {
        return [];
      }
    }
  });

  const cases = commands.map((command) => {
    const specs = [...flagSpecs(command), ...argSpecs(command)];
    return `    ${command.name})\n      _arguments -s \\\n        ${specs.join(' \\\n        ')}\n      ;;`;
  });

  return `#compdef codify
${header(version)}

_codify_targets() {
  local -a items
  local file
  for file in ${sq(lists.resources)} ${sq(lists.templates)}; do
    [[ -r $file ]] && items+=("\${(@f)$(<$file)}")
  done
  # name<TAB>description -> name:description, with the colons of the description escaped
  items=("\${(@)items//:/\\\\:}")
  items=("\${(@)items/$'\\t'/:}")
  _describe -t targets 'resource types and templates' items
}

_codify() {
  local -a commands
  commands=(
${commands.map((command) => `    ${sq(`${command.name}:${command.description.replaceAll(':', String.raw`\:`)}`)}`).join('\n')}
  )

  if (( CURRENT == 2 )); then
    _describe -t commands 'codify commands' commands
    return
  fi

  local cmd=$words[2]
  shift words
  (( CURRENT-- ))
  case $cmd in
${cases.join('\n')}
  esac
}

_codify "$@"
`;
}

export function bashScript(commands: CompletionCommand[], lists: CompletionLists, version: string): string {
  const flagWords = (command: CompletionCommand) => command.flags
    .flatMap((flag) => [`--${flag.name}`, ...(flag.char ? [`-${flag.char}`] : [])])
    .join(' ');

  const valueCases = commands.flatMap((command) => command.flags
    .filter((flag) => flag.options)
    .map((flag) => `    ${[`--${flag.name}`, ...(flag.char ? [`-${flag.char}`] : [])].map((f) => `${command.name}:${f}`).join('|')}) COMPREPLY=($(compgen -W ${sq(flag.options!.join(' '))} -- "$cur")); return ;;`));

  const argCases = commands.flatMap((command) => {
    const first = command.args[0];
    if (first?.kind === 'targets') {
      return [`    ${command.name}) COMPREPLY=($(compgen -W "$(cut -f1 ${sq(lists.resources)} ${sq(lists.templates)} 2>/dev/null)" -- "$cur")) ;;`];
    }

    if (first?.kind === 'options') {
      return [`    ${command.name}) (( COMP_CWORD == 2 )) && COMPREPLY=($(compgen -W ${sq(first.options!.join(' '))} -- "$cur")) ;;`];
    }

    return [];
  });

  return `${header(version)}

_codify() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local prev="\${COMP_WORDS[COMP_CWORD-1]}"
  COMPREPLY=()

  if (( COMP_CWORD == 1 )); then
    COMPREPLY=($(compgen -W ${sq(commands.map((c) => c.name).join(' '))} -- "$cur"))
    return
  fi

  local cmd="\${COMP_WORDS[1]}"
  case "$cmd:$prev" in
${valueCases.join('\n')}
  esac

  if [[ $cur == -* ]]; then
    case "$cmd" in
${commands.map((command) => `      ${command.name}) COMPREPLY=($(compgen -W ${sq(flagWords(command))} -- "$cur")) ;;`).join('\n')}
    esac
    return
  fi

  # Files and folders (apply, plan, ...) come from -o default
  case "$cmd" in
${argCases.join('\n')}
  esac
}

complete -o default -o bashdefault -F _codify codify
`;
}

export function fishScript(commands: CompletionCommand[], lists: CompletionLists, version: string): string {
  const fq = (value: string) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", String.raw`\'`)}'`;
  const lines = [header(version), '', 'complete -c codify -f'];

  for (const command of commands) {
    lines.push(`complete -c codify -n __fish_use_subcommand -a ${fq(command.name)} -d ${fq(command.description)}`);
  }

  for (const command of commands) {
    const when = `-n ${fq(`__fish_seen_subcommand_from ${command.name}`)}`;
    for (const flag of command.flags) {
      const short = flag.char ? ` -s ${flag.char}` : '';
      const value = flag.options ? ` -x -a ${fq(flag.options.join(' '))}` : (flag.takesFile ? ' -r -F' : (flag.takesValue ? ' -x' : ''));
      lines.push(`complete -c codify ${when}${short} -l ${flag.name}${value} -d ${fq(flag.description)}`);
    }

    const first = command.args[0];
    switch (first?.kind) {
    case 'files': {
      lines.push(`complete -c codify ${when} -F`);
    
    break;
    }

    case 'options': {
      lines.push(`complete -c codify ${when} -a ${fq(first.options!.join(' '))}`);
    
    break;
    }

    case 'targets': {
      lines.push(`complete -c codify ${when} -a ${fq(`(cat ${fq(lists.resources)} ${fq(lists.templates)} 2>/dev/null)`)}`);
    
    break;
    }
    // No default
    }
  }

  return `${lines.join('\n')}\n`;
}

/** A single-quoted PowerShell string */
function pq(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * PowerShell (Windows PowerShell 5.1 and PowerShell 7): a native argument completer for codify, dot-sourced from the
 * user's profile. Returning nothing lets PowerShell complete files and folders.
 */
export function powershellScript(commands: CompletionCommand[], lists: CompletionLists, version: string): string {
  const array = (values: string[]) => `@(${values.map((v) => pq(v)).join(', ')})`;
  const commandEntries = commands.map((command) => {
    const flags = command.flags.map((flag) => `@{ Names = ${array([`--${flag.name}`, ...(flag.char ? [`-${flag.char}`] : [])])}; Description = ${pq(flag.description)}; Options = ${array(flag.options ?? [])}; TakesValue = $${flag.takesValue} }`);
    const first = command.args[0];
    return `    @{ Name = ${pq(command.name)}; Description = ${pq(command.description)}; Kind = ${pq(first?.kind ?? 'none')}; Options = ${array(first?.options ?? [])}; Flags = @(\n${flags.map((f) => `        ${f}`).join(',\n')}\n      ) }`;
  });

  return `${header(version)}

$global:CodifyCompletion = @{
  Resources = ${pq(lists.resources)}
  Templates = ${pq(lists.templates)}
  Commands = @(
${commandEntries.join(',\n')}
  )
}

Register-ArgumentCompleter -Native -CommandName 'codify', 'codify.exe' -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)

  $data = $global:CodifyCompletion
  $result = {
    param($name, $description, $type)
    $tip = if ($description) { $description } else { $name }
    [System.Management.Automation.CompletionResult]::new($name, $name, $type, $tip)
  }

  # The words before the cursor, without the one being completed
  $words = @($commandAst.CommandElements | Where-Object { $_.Extent.EndOffset -le $cursorPosition } | ForEach-Object { $_.ToString() })
  if ($wordToComplete -ne '' -and $words.Count -gt 0 -and $words[$words.Count - 1] -eq $wordToComplete) {
    $words = @($words | Select-Object -First ($words.Count - 1))
  }

  if ($words.Count -le 1) {
    foreach ($command in $data.Commands) {
      if ($command.Name -like "$wordToComplete*") { & $result $command.Name $command.Description 'ParameterValue' }
    }
    return
  }

  $command = $data.Commands | Where-Object { $_.Name -eq $words[1] } | Select-Object -First 1
  if (-not $command) { return }

  $previous = $words[$words.Count - 1]
  $flag = $command.Flags | Where-Object { $_.Names -contains $previous } | Select-Object -First 1
  if ($flag -and $flag.TakesValue) {
    foreach ($option in $flag.Options) {
      if ($option -like "$wordToComplete*") { & $result $option $option 'ParameterValue' }
    }
    return
  }

  if ($wordToComplete.StartsWith('-')) {
    foreach ($candidate in $command.Flags) {
      foreach ($name in $candidate.Names) {
        if ($name -like "$wordToComplete*") { & $result $name $candidate.Description 'ParameterName' }
      }
    }
    return
  }

  switch ($command.Kind) {
    'targets' {
      foreach ($file in @($data.Resources, $data.Templates)) {
        if (-not (Test-Path -LiteralPath $file)) { continue }
        foreach ($line in Get-Content -LiteralPath $file -Encoding UTF8) {
          $name, $description = $line -split "\`t", 2
          if ($name -like "$wordToComplete*") { & $result $name $description 'ParameterValue' }
        }
      }
    }
    'options' {
      if ($words.Count -eq 2) {
        foreach ($option in $command.Options) {
          if ($option -like "$wordToComplete*") { & $result $option $option 'ParameterValue' }
        }
      }
    }
  }
}
`;
}

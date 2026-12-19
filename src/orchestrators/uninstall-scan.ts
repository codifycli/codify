import { chalk } from '../ui/palette.js';
import { OS, ResourceJson } from '@codifycli/schemas';
import os from 'node:os';

import { SubProcessName, ctx } from '../events/context.js';
import { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { parameterLabel } from '../ui/parameter-label.js';
import type { ApprovalMessage } from '../ui/template-command-formatter.js';
import { OsUtils } from '../utils/os-utils.js';
import { IMPORT_CONCURRENCY, mapConcurrent } from '../utils/map-concurrent.js';
import { removeSupersededTypes } from '../utils/superseded-types.js';
import { InitializeOrchestrator } from './init.js';

/** A resource type the scan found on the system */
export interface UninstallCandidate {
  type: string;
  /** What was found, for the list (ex: "Formulae: 12, Casks: 3", "2 found") */
  description?: string;
}

/** codify uninstall without targets: what the scan does, shown before asking to run it. Shared by the reporters. */
export function uninstallScanMessage(): ApprovalMessage {
  return {
    title: chalk.bold('codify uninstall was run without naming anything to uninstall'),
    lines: [
      'Codify can scan this machine for the tools, apps and settings it knows how to remove,',
      'then list what it found so you can pick what to uninstall.',
      '',
      chalk.dim('The scan only reads. Nothing is removed until you pick it and approve the plan.'),
      chalk.dim(`To skip the scan, name what to remove (ex: ${chalk.bold('codify uninstall nvm')}).`),
    ],
    question: 'Scan this machine?',
  };
}

export const UninstallScan = {
  /**
   * The resource types that can be destroyed (destroy mode isn't `never`) and are supported here (OS and distro).
   * A type superseded by another in the list is left out (ex: alias by aliases), like for init.
   */
  async scannableTypes(resourceDefinitions: ResourceDefinitionMap): Promise<string[]> {
    const distro = os.type() === OS.Linux ? await OsUtils.getOsRelease() : undefined;

    return removeSupersededTypes(
      [...resourceDefinitions.keys()]
        .filter((type) => resourceDefinitions.get(type)?.destroy?.mode !== 'never')
        // Virtual resources (node) stand for other resources, which the scan finds itself
        .filter((type) => !resourceDefinitions.get(type)?.virtual)
        .filter((type) => InitializeOrchestrator.filterByOperatingSystemAndDistro(type, resourceDefinitions, distro)),
      resourceDefinitions,
    );
  },

  /** Imports every scannable type (in parallel, the commands previewed under the spinner) and returns what exists. */
  async scan(pluginManager: PluginManager, resourceDefinitions: ResourceDefinitionMap): Promise<UninstallCandidate[]> {
    const types = await UninstallScan.scannableTypes(resourceDefinitions);

    const results = await ctx.subprocess(SubProcessName.SCAN_SYSTEM, () => pluginManager.previewCommands(() =>
      // Not all at once: each pending request holds listeners on the plugin process (MaxListenersExceededWarning)
      mapConcurrent(types, IMPORT_CONCURRENCY, async (type) => {
        try {
          // Resources that can't be imported (ex: alias) can still list their instances (empty for single ones)
          const response = resourceDefinitions.get(type)?.import?.disabled
            ? await pluginManager.findInstances(type)
            : await pluginManager.importResource({ core: { type }, parameters: {} }, true);
          return { type, found: (response.result ?? []).filter(Boolean) as ResourceJson[] };
        } catch (error) {
          ctx.debug(`Unable to scan for ${type}: ${error}`);
          return { type, found: [] };
        }
      })
    ));

    return results
      .filter(({ found }) => found.length > 0)
      .map(({ type, found }) => ({ type, description: describeFound(found, resourceDefinitions.get(type)?.destroy?.itemParameters) }))
      .sort((a, b) => a.type.localeCompare(b.type));
  },
};

/**
 * What was found, in a few words: the number of items of package and version managers (ex: "Formulae: 12, Casks: 3"),
 * else the number of instances when there are several. Never values (some may be sensitive).
 */
export function describeFound(found: ResourceJson[], itemParameters: string[] = []): string | undefined {
  const counts = itemParameters
    .map((parameter) => {
      const count = found.reduce((total, resource) => {
        const value = resource.parameters?.[parameter];
        return total + (Array.isArray(value) ? value.length : 0);
      }, 0);
      return count > 0 ? `${parameterLabel(parameter)}: ${count}` : null;
    })
    .filter(Boolean);

  if (counts.length > 0) {
    return counts.join(', ');
  }

  return found.length > 1 ? `${found.length} found` : undefined;
}

/** The Plain reporter's answer: 1-based numbers separated by commas or spaces, as 0-based indexes (an error message if invalid) */
export function parseNumberSelection(answer: string, count: number): number[] | string {
  const trimmed = answer.trim().toLowerCase();
  if (trimmed === '' || trimmed === 'none') {
    return [];
  }

  const numbers = trimmed.split(/[\s,]+/).filter(Boolean).map(Number);
  if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > count)) {
    return `Enter numbers between 1 and ${count}, separated by commas`;
  }

  return [...new Set(numbers)].map((n) => n - 1);
}

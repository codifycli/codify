import { chalk } from '../ui/palette.js';
import { OS } from '@codifycli/schemas';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { PluginInitOrchestrator } from '../common/initialize-plugins.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { ProcessName, SubProcessName, ctx } from '../events/context.js';
import { ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import type { CommandOutcome } from '../telemetry/run-stats.js';
import { prettyFormatFileDiff } from '../ui/file-diff-pretty-printer.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { FileUtils } from '../utils/file.js';
import { resolvePathWithVariables, tildify, untildify } from '../utils/index.js';
import { OsRelease, OsUtils } from '../utils/os-utils.js';
import { IMPORT_CONCURRENCY, mapConcurrent } from '../utils/map-concurrent.js';
import { removeSupersededTypes } from '../utils/superseded-types.js';

export interface InitArgs {
  path?: string;
  verbosityLevel?: number;
  includeSensitive?: boolean;
  skipBanner?: boolean;
}

export const InitializeOrchestrator = {

  /** Says how it ended: `cancelled` when the user didn't want the file saved */
  async run(args: InitArgs, reporter: Reporter): Promise<CommandOutcome> {
    await reporter.displayInitBanner(args.skipBanner)

    ctx.processStarted(ProcessName.INIT)
    await reporter.displayProgress();


    const { pluginManager, resourceDefinitions } = await PluginInitOrchestrator.run({
      ...args,
      forceEmptyProject: true,
    }, reporter);

    ctx.subprocessStarted(SubProcessName.IMPORT_RESOURCE)

    const currentDistro = os.type() === OS.Linux ? await OsUtils.getOsRelease() : undefined;

    // Omit sensitive resources and resources not supported on the current OS
    const typeIdsToImport = removeSupersededTypes(
      [...resourceDefinitions.keys()]
        .filter((typeId) => args.includeSensitive || (!args.includeSensitive && (resourceDefinitions.get(typeId)?.sensitiveParameters ?? []).length === 0))
        .filter((typeId) => this.filterByOperatingSystemAndDistro(typeId, resourceDefinitions, currentDistro)),
      resourceDefinitions,
    );

    // The commands the imports run are previewed under the spinner, like a plan's
    const importResults = await pluginManager.previewCommands(() => mapConcurrent(typeIdsToImport, IMPORT_CONCURRENCY, async (typeId) => {
      try {
        return await pluginManager.importResource({
          core: { type: typeId },
          parameters: {}
        }, true);
      } catch {
        return null;
      }
    }))
    ctx.subprocessFinished(SubProcessName.IMPORT_RESOURCE)

    const flattenedResults = importResults.filter(Boolean).flatMap(p => p?.result).filter(Boolean)

    const userSelectedTypes = await reporter.promptInitResultSelection([...new Set(flattenedResults.map((r) => r!.core.type))])
    ctx.log('Resource types were chosen to be imported.')

    const locationToSave = args.path
      ? await this.resolveSaveLocation(args.path)
      : await this.promptSaveLocation(reporter);
    ctx.log(`Save results to ${locationToSave}`)

    const resourcesRaw = flattenedResults.filter((r) => r && userSelectedTypes.includes(r.core.type))
      .map((r) => ResourceConfig.fromJson(r!))
      .map((r) => r.raw);
    const newFile = JSON.stringify(resourcesRaw, null, 2);

    // Show the file before it is written, like codify import does
    await reporter.displayFileModifications([{ file: locationToSave, modification: { newFile, diff: prettyFormatFileDiff('', newFile) } }]);
    if (!(await reporter.promptConfirmation(`Save the changes? (${tildify(locationToSave)})`))) {
      await reporter.hide();
      await reporter.displayMessage('Nothing was saved.');
      ctx.processFinished(ProcessName.INIT);
      return 'cancelled';
    }

    await reporter.hide();
    await FileUtils.writeFile(locationToSave, newFile);
    ctx.log('File successfully saved');

    await reporter.displayMessage(`
🎉🎉 Codify successfully initialized. 🎉🎉   
The imported configs were written to: ${locationToSave}

Use ${chalk.bgMagenta.bold(' codify plan ')} to compute changes and ${chalk.bgMagenta.bold(' codify apply ')} to apply them.
For more information visit: https://codifycli.com/docs.

Enjoy!
    `)

    ctx.processFinished(ProcessName.INIT);
    return 'success';
  },

  async promptSaveLocation(reporter: Reporter): Promise<string> {
    // A blank answer always works: codify.jsonc, or the first free codify-N.jsonc next to it
    const defaultLocation = await this.freeLocation(process.cwd());
    const question = `Where to save the new Codify configs? ${chalk.dim(`(leave blank for ${tildify(defaultLocation)})`)}`;
    let error: string | undefined;

    while (true) {
      const input = (await reporter.promptInput(question, error, tildify(defaultLocation)))?.trim();

      // eslint-disable-next-line no-await-in-loop
      const locationToSave = await this.resolveSaveLocation(input || defaultLocation);
      // eslint-disable-next-line no-await-in-loop
      if (!(await this.pathExists(locationToSave))) {
        return locationToSave;
      }

      error = `${tildify(locationToSave)} already exists. Type another file or folder, or leave blank for ${tildify(defaultLocation)}.`;
    }
  },

  /** codify.jsonc in the directory, or codify-2.jsonc, codify-3.jsonc... when it is taken */
  async freeLocation(directory: string): Promise<string> {
    for (let n = 1; ; n++) {
      const location = path.join(directory, n === 1 ? 'codify.jsonc' : `codify-${n}.jsonc`);
      // eslint-disable-next-line no-await-in-loop
      if (!(await this.pathExists(location))) {
        return location;
      }
    }
  },

  /** A directory means a codify.jsonc inside it. */
  async resolveSaveLocation(input: string): Promise<string> {
    const location = path.resolve(untildify(resolvePathWithVariables(input)));
    const isDirectory = await fs.stat(location).then((s) => s.isDirectory(), () => false);
    return isDirectory ? path.join(location, 'codify.jsonc') : location;
  },

  async pathExists(location: string): Promise<boolean> {
    try {
      await fs.lstat(location);
      return true;
    } catch {
      return false;
    }
  },

  /** Whether a resource type can be applied here: its OS, then (on Linux) its distributions, families included. */
  filterByOperatingSystemAndDistro(typeId: string, resourceDefinitions: ResourceDefinitionMap, linuxDistro?: OsRelease): boolean {
    const definition = resourceDefinitions.get(typeId);
    const supportedOperatingSystems = definition?.operatingSystems;
    if (supportedOperatingSystems && supportedOperatingSystems.length > 0 && !supportedOperatingSystems.includes(os.type() as OS)) {
      return false;
    }

    return os.type() !== OS.Linux || OsUtils.supportsDistro(definition?.linuxDistros, linuxDistro);
  }
};

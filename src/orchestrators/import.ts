import { chalk } from '../ui/palette.js';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ApiClient } from '../api/backend/index.js';
import { InitializationResult, PluginInitOrchestrator } from '../common/initialize-plugins.js';
import { LoginHelper } from '../connect/login-helper.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { ResourceInfo } from '../entities/resource-info.js';
import { ProcessName, SubProcessName, ctx } from '../events/context.js';
import { FileModificationCalculator } from '../generators/file-modification-calculator.js';
import { ModificationType } from '../generators/index.js';
import { FileUpdater } from '../generators/writer.js';
import { CodifyParser } from '../parser/index.js';
import { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import type { CommandOutcome } from '../telemetry/run-stats.js';
import { prettyFormatFileDiff } from '../ui/file-diff-pretty-printer.js';
import { PromptType, Reporter } from '../ui/reporters/reporter.js';
import { FileUtils } from '../utils/file.js';
import { groupBy, sleep } from '../utils/index.js';
import { IMPORT_CONCURRENCY, mapConcurrent } from '../utils/map-concurrent.js';
import { removeSupersededTypes } from '../utils/superseded-types.js';
import { wildCardMatch } from '../utils/wild-card-match.js';
import { LoginOrchestrator } from './login.js';
import type { ResolvedVariable } from '../variables/variable-resolver.js';

export type ImportResult = { result: ResourceConfig[], errors: string[] }

export interface ImportArgs {
  typeIds?: string[];
  path: string;
  updateExisting?: boolean;
  includeSensitive?: boolean;
  verbosityLevel?: number;
  // Values for variables (--var). Used instead of asking.
  variableValues?: ResolvedVariable[];
  // The dashboard document being run and the saved secrets approved on the dashboard (codify connect)
  documentId?: string;
  approvedSecrets?: string[];
}

enum SaveType {
  EXISTING,
  NEW,
  NONE
}

export class ImportOrchestrator {
  /** Says how it ended: `no_changes` when the file already has it, `cancelled` when the user didn't want it saved */
  static async run(
    args: ImportArgs,
    reporter: Reporter
  ): Promise<CommandOutcome> {
    const typeIds = args.typeIds?.filter(Boolean)
    ctx.processStarted(ProcessName.IMPORT)

    const initializationResult = await PluginInitOrchestrator.run(
      // Variables are resolved so that resources are imported with their values. Templates are left as they are.
      { ...args, allowEmptyProject: true, resolveVariables: true },
      reporter
    );

    return (!typeIds || typeIds.length === 0
      ? ImportOrchestrator.autoImportAll(reporter, initializationResult, args)
      : ImportOrchestrator.runNewImport(typeIds, reporter, initializationResult, args));
  }

  static async autoImportAll(reporter: Reporter, initializeResult: InitializationResult, args: ImportArgs): Promise<CommandOutcome> {
    const { project, pluginManager, resourceDefinitions } = initializeResult;

    ctx.subprocessStarted(SubProcessName.IMPORT_RESOURCE)

    // Omit sensitive resources if not included, and resources whose state is already imported by another resource
    const typeIdsToImport = removeSupersededTypes(
      [...resourceDefinitions.keys()]
        .filter((typeId) => args.includeSensitive || (!args.includeSensitive && (resourceDefinitions.get(typeId)?.sensitiveParameters ?? []).length === 0)),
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

    ctx.subprocessFinished(SubProcessName.IMPORT_RESOURCE);

    const flattenedResults = importResults.filter(Boolean).flatMap(p => p?.result).filter(Boolean)

    const userSelectedTypes = await reporter.promptInitResultSelection([...new Set(flattenedResults.map((r) => r!.core.type))])
    ctx.log('Resource types were chosen to be imported.')

    ctx.processFinished(ProcessName.IMPORT);

    const importedResources = flattenedResults.filter((r) => r && userSelectedTypes.includes(r.core.type))
      .map((r) => ResourceConfig.fromJson(r!));

    const resourceInfoList = await pluginManager.getMultipleResourceInfo(
      [...project.resourceConfigs, ...importedResources].map((r) => r.type),
    );

    return ImportOrchestrator.saveResults(
      reporter,
      { result: importedResources, errors: [] },
      project,
      resourceInfoList,
      pluginManager,
      args
    )
  }

  /** Import new resources. Type ids supplied. This will ask for any required parameters */
  static async runNewImport(typeIds: string[], reporter: Reporter, initializeResult: InitializationResult, args: ImportArgs): Promise<CommandOutcome> {
    const { project, pluginManager, resourceDefinitions } = initializeResult;

    const matchedTypes = this.matchTypeIds(typeIds, [...resourceDefinitions.keys()])
    await ImportOrchestrator.validate(matchedTypes, project, pluginManager, resourceDefinitions);

    const allResourceInfo = await pluginManager.getMultipleResourceInfo(matchedTypes);
    ImportOrchestrator.validateCanImport(typeIds, allResourceInfo, resourceDefinitions);

    // Wildcard matches can include resources that can't be imported. These are skipped.
    const resourceInfoList = allResourceInfo.filter((info) => info.canImport)

    const resourcesToImport = await ImportOrchestrator.getImportParameters(reporter, project, resourceInfoList);
    const importResult = await ImportOrchestrator.import(pluginManager, resourcesToImport);

    ctx.processFinished(ProcessName.IMPORT)

    await reporter.displayImportResult(importResult, false);

    resourceInfoList.push(...(await pluginManager.getMultipleResourceInfo(
      project.resourceConfigs.map((r) => r.type)
    )));
    return ImportOrchestrator.saveResults(reporter, importResult, project, resourceInfoList, pluginManager, args)
  }

  static async import(
    pluginManager: PluginManager,
    resources: ResourceConfig[],
  ): Promise<ImportResult> {
    const importedConfigs: ResourceConfig[] = [];
    const errors: string[] = [];

    ctx.subprocessStarted(SubProcessName.IMPORT_RESOURCE);

    await pluginManager.previewCommands(() => Promise.all(resources.map(async (resource) => {
      try {
        // Windows hosts: from the resource's target (a WSL distro through its relay)
        const response = await pluginManager.importResource(resource.toJson(), false, resource.target);

        if (response.result !== null && response.result.length > 0) {
          importedConfigs.push(...response
            ?.result
            ?.map((r) =>
              // Keep the name on the resource if possible, this makes it easier to identify where the import came from
              ResourceConfig.fromJson({ ...r, core: { ...r.core, name: resource.name } })
            ) ?? []
          );
        } else {
          errors.push(`Unable to import resource '${resource.type}', resource not found`);
        }
      } catch (error: any) {
        errors.push(error.message ?? error);
      }
    })));

    ctx.subprocessFinished(SubProcessName.IMPORT_RESOURCE);

    return {
      result: importedConfigs,
      errors,
    }
  }

  static async saveResults(
    reporter: Reporter,
    importResult: ImportResult,
    project: Project,
    resourceInfoList: ResourceInfo[],
    pluginManager: PluginManager,
    args: ImportArgs,
  ): Promise<CommandOutcome> {
    // Special handling for remote-file resources. Offer to save them remotely if any changes are detected on import.
    await ImportOrchestrator.handleCodifyRemoteFiles(reporter, importResult);

    const multipleCodifyFiles = project.codifyFiles.length > 1;
    const saveType = await ImportOrchestrator.getSaveType(reporter, project, args);

    // Update an existing file
    if (saveType === SaveType.EXISTING) {
      const file = multipleCodifyFiles
        ? project.codifyFiles[await reporter.promptOptions('\nIf new resources are added, where to write them?', project.codifyFiles)]
        : project.codifyFiles[0];
      return ImportOrchestrator.updateExistingFiles(reporter, project, importResult, resourceInfoList, file, pluginManager);
    }

    // Write to a new file
    if (saveType === SaveType.NEW) {
      const newFileName = await ImportOrchestrator.generateNewImportFileName();
      return ImportOrchestrator.saveNewFile(reporter, newFileName, importResult);
    }

    // No writes
    await reporter.displayImportResult(importResult, true);
    await reporter.displayMessage('\n🎉 Imported completed 🎉')

    await sleep(100);
    return 'success';
  }

  static async updateExistingFiles(
    reporter: Reporter,
    existingProject: Project,
    importResult: ImportResult,
    resourceInfoList: ResourceInfo[],
    preferredFile: string, // File to write any new resources (unknown file path)
    pluginManager: PluginManager,
  ): Promise<CommandOutcome> {
    const groupedResults = groupBy(importResult.result, (r) =>
      existingProject.findSpecific(r.type, r.name)?.sourceMapKey?.split('#')?.[0] ?? 'unknown'
    )

    // New resources exists (they don't belong to any existing files)
    if (groupedResults.unknown) {
      groupedResults[preferredFile] = [
        ...(groupedResults.unknown ?? []),
        ...(groupedResults[preferredFile] ?? []),
      ]
      delete groupedResults.unknown;
    }

    const diffs = await Promise.all(Object.entries(groupedResults).map(async ([filePath, imported]) => {
      // The project of the run is used for its own file: its variables are resolved (resources are matched with their
      // values) and the resources whose when condition doesn't match are not part of it. The file is still written from
      // its contents, so ${{ }} references and core properties are kept (see FileModificationCalculator).
      const existing = filePath === existingProject.codifyFiles[0] ? existingProject : await CodifyParser.parse(filePath!);
      ImportOrchestrator.attachResourceInfo(imported, resourceInfoList);
      ImportOrchestrator.attachResourceInfo(existing.resourceConfigs, resourceInfoList);

      const modificationCalculator = new FileModificationCalculator(existing);
      const modification = await modificationCalculator.calculate(
        imported.map((resource) => ({
          modification: ModificationType.INSERT_OR_UPDATE,
          resource
        })),
        // Handle matching here since we need the plugin to determine if two configs represent the same underlying resource
        async (resource, array) => {
          const match = await pluginManager.match(resource, array.filter((r) => r.type === resource.type));
          return array.findIndex((i) => i.isDeepEqual(match));
        }
      );

      return { file: filePath!, modification };
    }));

    // No changes to be made
    if (diffs.every((d) => d.modification.diff === '')) {
      await reporter.displayMessage('\nNo changes are needed! Exiting...')

      // Wait for the message to display before we exit
      await sleep(100);
      return 'no_changes';
    }

    await reporter.displayFileModifications(diffs);
    const shouldSave = await reporter.promptConfirmation('Save the changes?');
    if (!shouldSave) {
      await reporter.displayMessage('\nSkipping save! Exiting...');

      // Wait for the message to display before we exit
      await sleep(100);
      return 'cancelled';
    }

    for (const diff of diffs) {
      await FileUpdater.write(diff.file, diff.modification.newFile);
    }

    await reporter.displayMessage('\n🎉 Imported completed and saved to file 🎉');

    // Wait for the message to display before we exit
    await sleep(100);
    return 'success';
  }

  // Special handling for codify remote files. Import and refresh can automatically save file updates.
  static async handleCodifyRemoteFiles(reporter: Reporter, importResult: ImportResult) {
    try {
      if (!importResult.result.some((r) => r.type === 'remote-file')) {
        return;
      }

      if (!LoginHelper.get()?.isLoggedIn) {
        await LoginOrchestrator.run();
      }

      const credentials = LoginHelper.get()!.credentials!.accessToken;

      const filesToUpdate = [];
      const remoteFiles = importResult.result.filter((r) => r.type === 'remote-file');
      for (const file of remoteFiles) {
        if (!file.parameters.remote || !file.parameters.hash) {
          continue;
        }

        let hash: string
        try {
          hash = await ApiClient.getRemoteFileHash(file.parameters.remote as string, credentials);
        } catch {
          hash = '';
        }

        if (hash && hash !== '' && file.parameters.onlyCreate) {
          continue;
        }

        if (hash !== file.parameters.hash) {
          filesToUpdate.push(file);
        }
      }

      if (filesToUpdate.length === 0) {
        return;
      }

      const fileNames = filesToUpdate.map((f, idx) => `${idx + 1}. ${f.parameters.path} -> ${f.parameters.remote}`).join(',\n');
      const shouldUpdate = await reporter.promptConfirmation(
        `The following files have been updated:\n${fileNames}\n\nDo you want to upload the changes to Codify cloud? ${chalk.bold('(Warning this will override any existing data!)')}`,
      );

      if (!shouldUpdate) {
        return;
      }

      for (const file of filesToUpdate) {
        if (!file.parameters.path) {
          console.warn(`Unable to find file path for file ${file.parameters.remote}`)
          continue;
        }

        const content = await fs.readFile(file.parameters.path as string);
        await ApiClient.updateRemoteFile(file.parameters.remote as string, new Blob([content]), credentials);
      }

      ctx.log('Successfully uploaded changes to Codify cloud');
    } catch {
      console.warn('Unable to process remote-files');
    }
  }

  private static matchTypeIds(typeIds: string[], validTypeIds: string[]): string[] {
    const result: string[] = [];
    const unsupportedTypeIds: string[] = [];

    for (const typeId of typeIds) {
      if (!typeId.includes('*') && !typeId.includes('?')) {
        const matched = validTypeIds.includes(typeId);
        if (!matched) {
          unsupportedTypeIds.push(typeId);
          continue;
        }

        result.push(typeId)
        continue;
      }

      const matched = validTypeIds.filter((valid) => wildCardMatch(valid, typeId))
      if (matched.length === 0) {
        unsupportedTypeIds.push(typeId);
        continue;
      }

      result.push(...matched);
    }

    if (unsupportedTypeIds.length > 0) {
      throw new Error(`The following resources cannot be imported. No plugins found that support the following types:
${JSON.stringify(unsupportedTypeIds)}`);
    }

    return result;
  }

  private static async validate(typeIds: string[], project: Project, pluginManager: PluginManager, resourceDefinitions: ResourceDefinitionMap): Promise<void> {
    project.validateTypeIds(resourceDefinitions);

    const unsupportedTypeIds = typeIds.filter((type) => !resourceDefinitions.has(type));
    if (unsupportedTypeIds.length > 0) {
      throw new Error(`The following resources cannot be imported. No plugins found that support the following types:
${JSON.stringify(unsupportedTypeIds)}`);
    }
  }

  /** Resources requested by name (not by a wildcard) must be importable. Otherwise the import silently does nothing. */
  private static validateCanImport(typeIds: string[], resourceInfoList: ResourceInfo[], resourceDefinitions: ResourceDefinitionMap): void {
    const nonImportable = resourceInfoList.filter((info) => !info.canImport);
    const allSkipped = resourceInfoList.length > 0 && nonImportable.length === resourceInfoList.length;
    const explicitlyRequested = nonImportable.filter((info) => allSkipped || typeIds.includes(info.type));

    if (explicitlyRequested.length === 0) {
      return;
    }

    const details = explicitlyRequested.map((info) => {
      const supersededBy = resourceDefinitions.get(info.type)?.import?.supersededBy;
      return supersededBy
        ? `'${info.type}' cannot be imported. Import '${supersededBy}' instead (ex: codify import ${supersededBy})`
        : `'${info.type}' cannot be imported`;
    });

    throw new Error(`The following resources do not support import:\n${details.join('\n')}`);
  }

  private static async getImportParameters(reporter: Reporter, project: Project, resourceInfoList: ResourceInfo[]): Promise<Array<ResourceConfig>> {
    // Figure out which resources we need to prompt the user for additional info (based on the resource info)
    const [noPrompt, askPrompt] = resourceInfoList.reduce((result, info) => {
      info.getRequiredParameters().length === 0 ? result[0].push(info) : result[1].push(info);
      return result;
    }, [<ResourceInfo[]>[], <ResourceInfo[]>[]])

    askPrompt.forEach((info) => {
      const matchedResources = project.findAll(info.type);
      if (matchedResources.length > 0) {
        info.attachDefaultValues(matchedResources[0]);
      }
    })

    if (askPrompt.length > 0) {
      await reporter.displayImportWarning(askPrompt.map((r) => r.type), noPrompt.map((r) => r.type));
    }

    const userSupplied = await reporter.promptUserForValues(askPrompt, PromptType.IMPORT);

    return [
      ...noPrompt.map((info) => new ResourceConfig({ type: info.type })),
      ...userSupplied
    ]
  }
  
  private static async getSaveType(
    reporter: Reporter,
    project: Project,
    args: ImportArgs,
  ): Promise<SaveType> {
    const projectExists = project.exists();
    const multipleCodifyFiles = project.codifyFiles.length > 1;
    
    if (args.updateExisting && projectExists) {
      return SaveType.EXISTING;
    }

    const promptResult = await reporter.promptOptions(
        '\nDo you want to save the results?',
        [
          projectExists ?
            multipleCodifyFiles ? 'Update existing files' : `Update existing file (${project.codifyFiles})`
            : undefined,
          'In a new file',
          'No'
        ].filter(Boolean) as string[]
      );
    
    if (projectExists) {
      switch (promptResult) {
        case 0: { return SaveType.EXISTING; }
        case 1: { return SaveType.NEW; }
        case 2: { return SaveType.NONE; }
      }
    } else {
      switch (promptResult) {
        case 0: { return SaveType.NEW; }
        case 1: { return SaveType.NONE; }
      }
    }

    throw new Error('Unexpected response from prompt');
  }

  private static async saveNewFile(reporter: Reporter, filePath: string, importResult: ImportResult): Promise<CommandOutcome> {
    const newFile = JSON.stringify(importResult.result.map((r) => r.raw), null, 2);
    const diff = prettyFormatFileDiff('', newFile);

    await reporter.displayFileModifications([{ file: filePath, modification: { newFile, diff } }]);

    const shouldSave = await reporter.promptConfirmation(`Save the changes? (${filePath})`);
    if (!shouldSave) {
      await reporter.displayMessage('\nSkipping save! Exiting...');

      // Wait for the message to display before we exit
      await sleep(100);
      return 'cancelled';
    }

    await FileUpdater.write(filePath, newFile);

    await reporter.displayMessage('\n🎉 Imported completed and saved to file 🎉');

    // Wait for the message to display before we exit
    await sleep(100);
    return 'success';
  }

  private static async generateNewImportFileName(): Promise<string> {
    const cwd = process.cwd();

    let fileName = path.join(cwd, 'import.codify.jsonc')
    let counter = 1;

    while (true) {
      if (!(await FileUtils.fileExists(fileName))) {
        return fileName;
      }

      fileName = path.join(cwd, `import-${counter}.codify.jsonc`);
      counter++;
    }
  }

  // We have to attach additional info to the imported configs to make saving easier
  private static attachResourceInfo(resources: ResourceConfig[], resourceInfoList: ResourceInfo[]): void {
    resources.forEach((resource) => {
      const matchedInfo = resourceInfoList.find((info) => info.type === resource.type)!;
      if (!matchedInfo) {
        throw new Error(`Could not find type ${resource.type} in the resource info`);
      }

      resource.attachResourceInfo(matchedInfo);
    })
  }
}


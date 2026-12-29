import {
  FindInstancesResponseData,
  GetResourceInfoResponseData,
  ImportResponseData,
  InitializeResponseData,
  MatchResponseData,
  ParameterOperation,
  PlanRequestData,
  ResolveRequestData,
  ResolveResponseData,
  ResourceJson,
  ResourceOperation,
  ValidateResponseData,
} from '@codifycli/schemas';
import { randomUUID } from 'node:crypto';

import { ResourcePlan } from '../entities/plan.js';
import { ResourceConfig } from '../entities/resource-config.js';
import type { IPlugin } from '../plugins/plugin.js';
import type { TargetPlugins, TargetPluginsContext } from '../plugins/target-plugins.js';
import { Ajv, type ValidateFunction } from 'ajv';

// Plugin schemas are generated (zod): keywords this CLI's strict instance doesn't know must not fail the check
const schemaAjv = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false, validateFormats: false });

/** Parameters the plugin never gets as values to check (nulls are left out, like plugin-core does) */
function cleanParameters(parameters: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(parameters).filter(([, value]) => value !== null && value !== undefined));
}

/**
 * The plugins of a WSL distro that doesn't exist yet (docs/windows-support.md, "Optimistic plan"). Nothing in it can
 * be refreshed, so its resources are planned as creates. Parameters are checked against the resource's JSON schema with
 * the definitions of the plugin on the host (it describes every type, also Linux only ones); the plugin's own validation
 * runs once the relay is up, when the apply plans the distro again right after the `wsl` resource created it.
 */
export class OptimisticPlugin implements IPlugin {
  private readonly schemas = new Map<string, Promise<GetResourceInfoResponseData>>();
  private readonly validators = new Map<string, ValidateFunction | null>();

  constructor(private readonly distro: string, private readonly host: IPlugin) {}

  async initialize(): Promise<InitializeResponseData> {
    return { resourceDefinitions: [] };
  }

  async getResourceInfo(type: string): Promise<GetResourceInfoResponseData> {
    let info = this.schemas.get(type);
    if (!info) {
      info = this.host.getResourceInfo(type);
      this.schemas.set(type, info);
    }

    return info;
  }

  async validate(configs: ResourceConfig[]): Promise<ValidateResponseData> {
    const resourceValidations = await Promise.all(configs.map(async (config) => {
      const validator = await this.validatorFor(config.type);
      const base = { resourceName: config.name, resourceType: config.type };
      if (!validator) {
        return { ...base, isValid: true, schemaValidationErrors: [] };
      }

      const isValid = validator(cleanParameters(config.parameters)) as boolean;
      return { ...base, isValid, schemaValidationErrors: isValid ? [] : [...(validator.errors ?? [])] };
    }));

    return { resourceValidations } as ValidateResponseData;
  }

  private async validatorFor(type: string): Promise<ValidateFunction | null> {
    if (!this.validators.has(type)) {
      const { schema } = await this.getResourceInfo(type);
      let validator: ValidateFunction | null = null;
      if (schema) {
        const { $id: _id, $schema: _schema, ...rest } = schema;
        try {
          validator = schemaAjv.compile(rest);
        } catch {
          // A schema this Ajv can't compile: the plugin checks it once the distro exists
        }
      }

      this.validators.set(type, validator);
    }

    return this.validators.get(type)!;
  }

  /** Matching only compares configs: the host's plugin can answer it for every type */
  async match(resource: ResourceConfig, array: ResourceConfig[]): Promise<MatchResponseData> {
    try {
      return await this.host.match(resource, array);
    } catch {
      return {};
    }
  }

  async plan(request: PlanRequestData): Promise<ResourcePlan> {
    // A destroy (no desired config) has nothing to remove: the distro and everything in it don't exist
    if (!request.desired) {
      return new ResourcePlan({
        isStateful: request.isStateful,
        operation: ResourceOperation.NOOP,
        parameters: [],
        planId: randomUUID(),
        resourceName: request.core.name,
        resourceType: request.core.type,
      });
    }

    return new ResourcePlan({
      isStateful: request.isStateful,
      operation: ResourceOperation.CREATE,
      parameters: Object.entries(cleanParameters(request.desired ?? {})).map(([name, newValue]) => ({
        name,
        newValue,
        operation: ParameterOperation.ADD,
        previousValue: null,
      })),
      planId: randomUUID(),
      resourceName: request.core.name,
      resourceType: request.core.type,
    });
  }

  async apply(plan: ResourcePlan): Promise<void> {
    throw new Error(`${plan.id} can't be applied before the WSL distro ${this.distro} exists.`);
  }

  /** Nothing is installed in a distro that doesn't exist */
  async import(config: ResourceJson): Promise<ImportResponseData> {
    return { request: config, result: [] };
  }

  async findInstances(type: string): Promise<FindInstancesResponseData> {
    return { request: { core: { type } }, result: [] };
  }

  async suggest(): Promise<string[]> {
    return [];
  }

  /**
   * Virtual resources (node) are resolved by the host's plugin. Nothing is installed in a new distro, so its answer is
   * the resource to install, except that it checks what is installed on the machine it runs on (Windows): a known
   * limitation until the relay can answer it.
   */
  async resolve(request: ResolveRequestData): Promise<ResolveResponseData> {
    return this.host.resolve(request);
  }

  kill(): void {}
}

/** TargetPlugins for a distro the apply creates: OptimisticPlugin for every plugin */
export class OptimisticTargetPlugins implements TargetPlugins {
  constructor(private readonly distro: string, private readonly context: TargetPluginsContext) {}

  async get(pluginName: string): Promise<IPlugin> {
    const host = this.context.localPlugin(pluginName);
    if (!host) {
      throw new Error(`Unable to find plugin ${pluginName}`);
    }

    return new OptimisticPlugin(this.distro, host);
  }

  dispose(): void {}
}

import {
  ErrorResponseDataSchema,
  FindInstancesRequestData,
  FindInstancesResponseData,
  FindInstancesResponseDataSchema,
  GetResourceInfoResponseData,
  GetResourceInfoResponseDataSchema,
  ImportRequestData,
  ImportResponseData,
  ImportResponseDataSchema,
  InitializeResponseData,
  InitializeResponseDataSchema,
  MatchResponseData,
  MatchResponseDataSchema,
  PlanRequestData,
  PlanResponseData,
  PlanResponseDataSchema,
  PluginErrorData,
  ResourceJson,
  ValidateResponseData,
  ValidateResponseDataSchema,
  SuggestRequestData,
  SuggestResponseData,
  ResolveRequestData,
  ResolveResponseData,
  ResolveResponseDataSchema,
} from '@codifycli/schemas';

import { ResourcePlan } from '../entities/plan.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { PluginError } from '../common/errors.js';
import { ajv } from '../utils/ajv.js';
import { PluginProcess } from './plugin-process.js';

const errorResponseValidator = ajv.compile(ErrorResponseDataSchema);
const initializeResponseValidator = ajv.compile(InitializeResponseDataSchema);
const validateResponseValidator = ajv.compile(ValidateResponseDataSchema);
const getResourceInfoResponseValidator = ajv.compile(GetResourceInfoResponseDataSchema);
const matchResponseValidator = ajv.compile(MatchResponseDataSchema);
const importResponseValidator = ajv.compile(ImportResponseDataSchema);
const findInstancesResponseValidator = ajv.compile(FindInstancesResponseDataSchema);
const planResponseValidator = ajv.compile(PlanResponseDataSchema);
const resolveResponseValidator = ajv.compile(ResolveResponseDataSchema);

export interface IPlugin {
  initialize(secureMode: boolean, verbosityLevel: number): Promise<InitializeResponseData>;
  validate(configs: ResourceConfig[]): Promise<ValidateResponseData>;
  getResourceInfo(type: string): Promise<GetResourceInfoResponseData>;
  match(resource: ResourceConfig, array: ResourceConfig[]): Promise<MatchResponseData>;
  import(config: ResourceJson, autoSearchAll?: boolean): Promise<ImportResponseData>;
  findInstances(type: string): Promise<FindInstancesResponseData>;
  suggest(type: string, parameter: string, query: string, parameters: Record<string, unknown>): Promise<string[]>;
  resolve(request: ResolveRequestData): Promise<ResolveResponseData>;
  plan(request: PlanRequestData): Promise<ResourcePlan>;
  apply(plan: ResourcePlan): Promise<void>;
  kill(): void;
}

export class Plugin implements IPlugin {

  process?: PluginProcess;
  name: string;
  version: string;
  path: string;

  // How the plugin's process is started: forked here by default, or through the WSL relay (RelayedPlugin)
  private readonly startProcess: (secureMode: boolean) => Promise<PluginProcess>;

  constructor(name: string, version: string, path: string, startProcess?: (secureMode: boolean) => Promise<PluginProcess>) {
    this.name = name;
    this.version = version;
    this.path = path;
    this.startProcess = startProcess ?? ((secureMode) => PluginProcess.start(this.path, this.name, secureMode));
  }

  async initialize(secureMode: boolean, verbosityLevel = 0): Promise<InitializeResponseData> {
    this.process = await this.startProcess(secureMode);

    const initializeResponse = await this.process.sendMessageForResult('initialize', { verbosityLevel });

    if (!this.validateInitializeResponse(initializeResponse.data)) {
      throw new Error(`Invalid initialize response from plugin: ${this.name}`);
    }

    return initializeResponse.data;
  }

  async validate(configs: ResourceConfig[]): Promise<ValidateResponseData> {
    const jsonConfigs = configs.map((c) => c.toJson());
    const result = await this.process!.sendMessageForResult('validate', { configs: jsonConfigs });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, 'validate', this.toErrorData(result.data));
    }

    if (!this.validateValidateResponse(result.data)) {
      throw new Error(`Plugin error: Invalid validate response from plugin: ${this.name}`);
    }

    return result.data;
  }

  async getResourceInfo(type: string): Promise<GetResourceInfoResponseData> {
    const result = await this.process!.sendMessageForResult('getResourceInfo', { type });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, type, this.toErrorData(result.data));
    }

    if (!this.validateGetResourceInfoResponse(result.data)) {
      throw new Error(`Plugin error: Invalid get resource info response from plugin: ${this.name}`);
    }

    return result.data;
  }

  async match(resource: ResourceConfig, array: ResourceConfig[]): Promise<MatchResponseData> {
    const result = await this.process!.sendMessageForResult('match', {
      resource: resource.toJson(),
      array: array.map((r) => r.toJson()),
    });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, resource.type, this.toErrorData(result.data));
    }

    if (!this.validateMatchResponse(result.data)) {
      throw new Error(`Plugin error: Invalid get resource info response from plugin: ${this.name}`);
    }

    return result.data;
  }

  async import(config: ResourceJson, autoSearchAll = false): Promise<ImportResponseData> {
    const result = await this.process!.sendMessageForResult('import', <ImportRequestData>{ ...config, autoSearchAll });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, config.core.type, this.toErrorData(result.data));
    }

    if (!this.validateImportResponse(result.data)) {
      throw new Error(`Plugin error: Invalid import response from plugin: ${this.name}`);
    }

    return result.data;
  }

  /**
   * Suggestions from the plugin for a parameter being written (installed versions, paths). [] when the plugin doesn't
   * support them (plugins built before the suggest message) or fails: suggestions are never worth an error.
   */
  async suggest(type: string, parameter: string, query: string, parameters: Record<string, unknown>): Promise<string[]> {
    try {
      const result = await this.process!.sendMessageForResult('suggest', <SuggestRequestData>{
        core: { type }, parameter, query, parameters,
      });
      const suggestions = (result.data as SuggestResponseData | undefined)?.suggestions;
      return result.isSuccessful() && Array.isArray(suggestions) ? suggestions.filter((s) => typeof s === 'string') : [];
    } catch {
      return [];
    }
  }

  /** The resources to plan in place of a virtual resource (ex: node → nvm with Node 22 added). */
  async resolve(request: ResolveRequestData): Promise<ResolveResponseData> {
    const result = await this.process!.sendMessageForResult('resolve', request);

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, request.resource.core.type, this.toErrorData(result.data));
    }

    if (!resolveResponseValidator(result.data)) {
      throw new Error(`Plugin error: plugin ${this.name} returned an invalid resolve response: ${JSON.stringify(resolveResponseValidator.errors, null, 2)}`);
    }

    return result.data as ResolveResponseData;
  }

  async findInstances(type: string): Promise<FindInstancesResponseData> {
    const result = await this.process!.sendMessageForResult('findInstances', <FindInstancesRequestData>{ core: { type } });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, type, this.toErrorData(result.data));
    }

    if (!this.validateFindInstancesResponse(result.data)) {
      throw new Error(`Plugin error: Invalid find instances response from plugin: ${this.name}`);
    }

    return result.data;
  }

  async plan(request: PlanRequestData): Promise<ResourcePlan> {
    const result = await this.process!.sendMessageForResult('plan', request);

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, request.core.type, this.toErrorData(result.data));
    }

    if (!this.validatePlanResponse(result.data)) {
      throw new Error(`Plugin error: plugin ${this.name} returned invalid plan response: ${JSON.stringify(planResponseValidator.errors, null, 2)}`)
    }

    return new ResourcePlan(result.data);
  }

  async apply(plan: ResourcePlan): Promise<void> {
    const result = await this.process!.sendMessageForResult('apply', { plan });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, plan.id, this.toErrorData(result.data));
    }
  }

  async setVerbosityLevel(verbosityLevel: number): Promise<void> {
    const result = await this.process!.sendMessageForResult('setVerbosityLevel', { verbosityLevel });

    if (!result.isSuccessful()) {
      throw new PluginError(this.name, 'setVerbosityLevel', this.toErrorData(result.data));
    }
  }

  private toErrorData(data: unknown): PluginErrorData {
    if (errorResponseValidator(data)) {
      return data as unknown as PluginErrorData;
    }
    return { errorType: 'unknown', message: typeof data === 'string' ? data : JSON.stringify(data, null, 2) };
  }

  kill() {
    this.process?.kill()
  }

  private validateInitializeResponse(response: unknown): response is InitializeResponseData {
    return initializeResponseValidator(response)
  }

  private validateValidateResponse(response: unknown): response is ValidateResponseData {
    return validateResponseValidator(response)
  }

  private validateGetResourceInfoResponse(response: unknown): response is GetResourceInfoResponseData {
    return getResourceInfoResponseValidator(response)
  }

  private validateMatchResponse(response: unknown): response is MatchResponseData {
    return matchResponseValidator(response)
  }

  private validateImportResponse(response: unknown): response is ImportResponseData {
    return importResponseValidator(response)
  }

  private validateFindInstancesResponse(response: unknown): response is FindInstancesResponseData {
    return findInstancesResponseValidator(response)
  }

  private validatePlanResponse(response: unknown): response is PlanResponseData {
    return planResponseValidator(response);
  }
}

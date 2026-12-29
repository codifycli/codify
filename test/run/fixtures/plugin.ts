// The mock resources, plus one that runs a command the user can type into, for the run protocol end-to-end tests
import { Plugin, Resource, type ResourceSettings, getPty, runPlugin } from '@codifycli/plugin-core';

import { getMockResources } from '../../orchestrator/mocks/get-mock-resources.js';

interface TalkerConfig { said?: string; [key: string]: unknown }

let isApplied = false;

class TalkerResource extends Resource<TalkerConfig> {
  getSettings(): ResourceSettings<TalkerConfig> {
    return {
      id: 'talker',
      operatingSystems: ['Darwin', 'Linux'] as never,
      schema: { type: 'object', properties: { said: { type: 'string' } }, additionalProperties: false } as never,
    };
  }

  async refresh(parameters: Partial<TalkerConfig>): Promise<Partial<TalkerConfig> | null> {
    return isApplied ? parameters : null;
  }

  async create(): Promise<void> {
    // The run's address must never reach plugins and their commands
    await getPty().spawn('echo "channel=[$CODIFY_RUN_CHANNEL$CODIFY_RUN_TOKEN]"');
    await getPty().spawn('printf "Your name? "; read name; echo "hello $name"');
    isApplied = true;
  }

  async destroy(): Promise<void> {}
}

runPlugin(Plugin.create('default', [...getMockResources(), new TalkerResource()]));

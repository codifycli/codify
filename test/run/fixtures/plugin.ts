// The mock resources, plus one that runs a command the user can type into, for the run protocol end-to-end tests
import { type ModifyPlan, Plugin, Resource, type ResourceSettings, getPty, runPlugin } from '@codifycli/plugin-core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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

interface BoxConfig { items?: string[]; [key: string]: unknown }

const BOX = path.join(os.homedir(), 'box.json');

/** Something that is on the machine before a run, with items to remove one by one (like a package manager) */
class BoxResource extends Resource<BoxConfig> {
  getSettings(): ResourceSettings<BoxConfig> {
    return {
      id: 'box',
      operatingSystems: ['Darwin', 'Linux'] as never,
      schema: {
        type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } }, additionalProperties: false,
      } as never,
      parameterSettings: { items: { canModify: true, destroyItems: true, type: 'array' } },
    };
  }

  async refresh(): Promise<Partial<BoxConfig> | null> {
    return fs.readFile(BOX, 'utf8').then((text) => ({ items: JSON.parse(text) }), () => null);
  }

  async create(plan: { desiredConfig: BoxConfig }): Promise<void> {
    await fs.writeFile(BOX, JSON.stringify(plan.desiredConfig.items ?? []));
  }

  async modify(_change: unknown, plan: ModifyPlan<BoxConfig>): Promise<void> {
    const removed = (plan.currentConfig.items ?? []).filter((item) => !plan.desiredConfig.items?.includes(item));
    const items: string[] = JSON.parse(await fs.readFile(BOX, 'utf8'));
    await fs.writeFile(BOX, JSON.stringify([...new Set([...items, ...plan.desiredConfig.items ?? []])].filter((item) => !removed.includes(item))));
  }

  async destroy(): Promise<void> {
    await fs.rm(BOX);
  }
}

runPlugin(Plugin.create('default', [...getMockResources(), new TalkerResource(), new BoxResource()]));

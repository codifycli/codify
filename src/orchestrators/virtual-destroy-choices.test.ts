import type { ResolveResponseData } from '@codifycli/schemas';
import { describe, expect, it, vi } from 'vitest';

import { ResourceConfig } from '../entities/resource-config.js';
import type { Reporter } from '../ui/reporters/reporter.js';
import { chooseVirtualDestroy, destroyChoicesRequest } from './virtual-destroy-choices.js';

const node = new ResourceConfig({ type: 'node' });

const response: ResolveResponseData = {
  satisfied: [],
  resources: [{ core: { type: 'nvm' }, parameters: { nodeVersions: ['26.1.0'] } }],
  choices: [
    {
      resource: { core: { type: 'nvm' }, parameters: {} },
      parameter: 'nodeVersions',
      items: [{ value: '20.11.1', selected: false }, { value: '26.1.0', selected: true }],
    },
    {
      resource: { core: { type: 'mise-tool', name: 'node' }, parameters: { plugin: 'node' } },
      parameter: 'versions',
      items: [{ value: '22', selected: false }],
    },
  ],
  unmanaged: [{ label: 'Node.js 18.19.1 (/usr/bin/node)' }],
};

describe('chooseVirtualDestroy', () => {
  it('lists every install with its provider, the matched ones selected', () => {
    const request = destroyChoicesRequest(node, response);
    expect(request.canDestroyResource).toBe(false);
    expect(request.items.map((i) => [i.label, i.description, i.declared])).toEqual([
      ['20.11.1', 'nvm', false],
      ['26.1.0', 'nvm', true],
      ['22', 'mise-tool.node', false],
    ]);
    expect(request.notes).toEqual(["Node.js 18.19.1 (/usr/bin/node) isn't installed with a version manager, so Codify leaves it."]);
  });

  it('removes what the user picks, grouped by provider', async () => {
    const reporter = {
      promptDestroyItems: vi.fn(async (request) => ({ destroyResource: false, items: [request.items[0], request.items[2]] })),
    } as unknown as Reporter;

    expect(await chooseVirtualDestroy(reporter, false)(node, response)).toEqual([
      { core: { type: 'nvm' }, parameters: { nodeVersions: ['20.11.1'] } },
      { core: { type: 'mise-tool', name: 'node' }, parameters: { plugin: 'node', versions: ['22'] } },
    ]);
  });

  it('removes nothing when nothing is picked', async () => {
    const reporter = { promptDestroyItems: async () => ({ destroyResource: false, items: [] }) } as unknown as Reporter;
    expect(await chooseVirtualDestroy(reporter, false)(node, response)).toEqual([]);
  });

  it('removes what the config matches with -y, and refuses when it matches nothing', async () => {
    const promptDestroyItems = vi.fn();
    const reporter = { promptDestroyItems } as unknown as Reporter;

    expect(await chooseVirtualDestroy(reporter, true)(node, response)).toEqual(response.resources);
    expect(promptDestroyItems).not.toHaveBeenCalled();
    await expect(chooseVirtualDestroy(reporter, true)(node, { ...response, resources: [] })).rejects.toThrow(/in a terminal without -y/);
  });

  it('falls back to the matches when the reporter can\'t ask', async () => {
    const reporter = { promptDestroyItems: async () => null } as unknown as Reporter;
    expect(await chooseVirtualDestroy(reporter, false)(node, response)).toEqual(response.resources);
  });
});

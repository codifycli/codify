import type { ResolveResponseData } from '@codifycli/schemas';

import type { ResourceConfig } from '../entities/resource-config.js';
import type { ChooseFromResolution } from '../common/virtual-resource-resolver.js';
import type { Reporter } from '../ui/reporters/reporter.js';
import type { DestroyItem, DestroyItemsRequest } from './destroy-items.js';

interface ChoiceValue {
  choice: number;
  value: string;
}

/**
 * Destroying a virtual resource (ex: `codify uninstall node`) lists everything that has it on the machine (every Node.js
 * version of nvm, fnm and mise) and asks which to remove. The versions the config matches are selected. Installs no
 * provider manages (ex: Homebrew's node) are shown as notes: they stay.
 *
 * Runs that can't ask (-y, no terminal, Json) remove what the config matches, and fail when it matches nothing (ex: no
 * version), so nothing is removed without being chosen.
 */
export function chooseVirtualDestroy(reporter: Reporter, autoApprove: boolean): ChooseFromResolution {
  return async (virtual, response) => {
    const request = destroyChoicesRequest(virtual, response);

    if (!autoApprove && reporter.promptDestroyItems) {
      const selection = await reporter.promptDestroyItems(request);
      if (selection) {
        return chosenResources(response, selection.items);
      }
    }

    if (response.resources.length === 0) {
      throw new Error(`Nothing in the config says which ${virtual.id} to remove. Run it in a terminal without -y to choose from what is installed, or give ${virtual.id} a version in the codify file.`);
    }

    return response.resources;
  };
}

export function destroyChoicesRequest(virtual: ResourceConfig, response: ResolveResponseData): DestroyItemsRequest {
  const items: DestroyItem[] = (response.choices ?? []).flatMap((choice, idx) => choice.items.map((item) => ({
    parameter: choice.parameter,
    value: { choice: idx, value: item.value } satisfies ChoiceValue,
    label: item.label ?? item.value,
    declared: item.selected,
    description: choice.resource.core.name ? `${choice.resource.core.type}.${choice.resource.core.name}` : choice.resource.core.type,
  })));

  const notes = (response.unmanaged ?? []).map((u) => `${u.label} isn't installed with a version manager, so Codify leaves it.`);

  return {
    resourceId: virtual.id,
    type: virtual.type,
    items,
    canDestroyResource: false,
    otherItemCount: null,
    notes: notes.length > 0 ? notes : undefined,
  };
}

/** One resource per provider with the items chosen in it */
export function chosenResources(response: ResolveResponseData, chosen: DestroyItem[]): ResolveResponseData['resources'] {
  const byChoice = new Map<number, string[]>();
  for (const item of chosen) {
    const { choice, value } = item.value as ChoiceValue;
    byChoice.set(choice, [...(byChoice.get(choice) ?? []), value]);
  }

  return [...byChoice.entries()].map(([idx, values]) => {
    const choice = response.choices![idx];
    return {
      core: choice.resource.core,
      parameters: { ...choice.resource.parameters, [choice.parameter]: values },
    };
  });
}

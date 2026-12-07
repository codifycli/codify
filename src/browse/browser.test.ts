import { describe, expect, it } from 'vitest';

import type { TemplateSummary } from '../api/dashboard/types.js';
import type { TemplateBrowserResults } from '../templates/template-browser.js';
import type { ResourceBrowserResults, ResourceSummary } from './resource-catalog.js';
import { Browser, type BrowseView, itemName } from './browser.js';

function template(name: string, applyCount = 0): TemplateSummary {
  return {
    id: name, name, profileName: 'codify', fullName: `@codify/${name}`, displayName: null, description: null,
    category: null, tags: [], os: [], applyCount, weeklyApplies: 0, ratingAvg: null, ratingCount: 0, scriptCount: 0,
    resourceTypes: [], version: null,
  };
}

function resource(type: string, category: null | string = null): ResourceSummary {
  return { asksFor: [], category, description: null, keywords: [], templateCount: 0, type };
}

const templates: TemplateBrowserResults = {
  popular: [template('web', 5)], searched: false, templates: [template('go'), template('rust')], total: 3,
};
const resources: ResourceBrowserResults = {
  popular: [resource('nvm', 'languages-runtimes')],
  resources: [resource('homebrew', 'package-managers'), resource('nvm', 'languages-runtimes'), resource('fnm', 'languages-runtimes')],
  searched: false,
};

function names(view: BrowseView): Array<[string, string[]]> {
  return view.sections.map((s) => [s.label, s.items.map(itemName)]);
}

describe('Browser.view', () => {
  it('shows the popular templates and resources on the All tab', () => {
    const view = Browser.view('all', '', templates, resources);
    expect(names(view)).toEqual([['Popular templates', ['web']], ['Popular resources', ['nvm']]]);
    expect(view.footer).toBe('tab to see every template and resource');
  });

  it('shows the matches of both kinds, templates first', () => {
    const view = Browser.view('all', 'node',
      { popular: [], searched: true, templates: [template('web')], total: 1 },
      { popular: [], resources: [resource('nvm')], searched: true });
    expect(names(view)).toEqual([['Templates', ['web']], ['Resources', ['nvm']]]);
  });

  it('puts the resources first when one is named exactly like the search', () => {
    const view = Browser.view('all', 'nvm',
      { popular: [], searched: true, templates: [template('web')], total: 1 },
      { popular: [], resources: [resource('nvm')], searched: true });
    expect(names(view)).toEqual([['Resources', ['nvm']], ['Templates', ['web']]]);
  });

  it('keeps the templates first when one is named exactly like the search, and puts it first', () => {
    const view = Browser.view('all', 'go',
      { popular: [], searched: true, templates: [template('golang'), template('go')], total: 2 },
      { popular: [], resources: [resource('go')], searched: true });
    expect(names(view)).toEqual([['Templates', ['go', 'golang']], ['Resources', ['go']]]);
  });

  it('falls back to the popular items when nothing matches', () => {
    const view = Browser.view('all', 'zzz', templates, resources);
    expect(view.notice).toBe('Nothing matches "zzz". Showing the popular ones.');
    expect(names(view)).toEqual([['Popular templates', ['web']], ['Popular resources', ['nvm']]]);
  });

  it('lists the templates as before on the Templates tab', () => {
    expect(names(Browser.view('template', '', templates, resources)))
      .toEqual([['Popular', ['web']], ['All templates', ['go', 'rust']]]);
  });

  it('groups the resources by category on the Resources tab', () => {
    expect(names(Browser.view('resource', '', templates, resources)))
      .toEqual([['Package managers', ['homebrew']], ['Languages & runtimes', ['nvm', 'fnm']]]);
    expect(names(Browser.view('resource', 'nv', templates, { popular: [], resources: [resource('nvm')], searched: true })))
      .toEqual([['Results (1)', ['nvm']]]);
  });

  it('shows one list when the registry has no categories', () => {
    expect(names(Browser.view('resource', '', null, { popular: [], resources: [resource('nvm'), resource('fnm')], searched: false })))
      .toEqual([['Resources', ['nvm', 'fnm']]]);
  });
});

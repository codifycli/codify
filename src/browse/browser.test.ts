import { describe, expect, it } from 'vitest';

import type { DocumentSummary, TemplateSummary } from '../api/dashboard/types.js';
import type { TemplateBrowserResults } from '../templates/template-browser.js';
import type { ResourceBrowserResults, ResourceSummary } from './resource-catalog.js';
import { Browser, type BrowseView, itemName, LOGIN_HINT } from './browser.js';
import { SetupCatalog } from './setup-catalog.js';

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

function setup(name: string, extra: Partial<DocumentSummary> = {}): DocumentSummary {
  return { id: name, isDefault: false, name, owned: true, ownerName: null, resources: ['homebrew'], updatedAt: null, ...extra };
}

const allSetups = [
  setup('Scratch'), setup('Work laptop', { isDefault: true }), setup('Home Mac'), setup('Linux box'),
  setup('Acme backend', { owned: false, ownerName: 'Acme' }),
];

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

  it("doesn't push a template named like the search below every resource that matches", () => {
    const gitResources = ['git', 'git-lfs', 'git-repositories', 'git-repository', 'github-cli', 'github-cli-auth'].map((t) => resource(t));
    const view = Browser.view('all', 'git',
      { popular: [], searched: true, templates: [template('github'), template('kubernetes-sre')], total: 2 },
      { popular: [], resources: gitResources, searched: true });
    expect(names(view)).toEqual([
      ['Resources', ['git', 'git-lfs', 'git-repositories']],
      ['Templates', ['github', 'kubernetes-sre']],
      ['More resources', ['git-repository', 'github-cli', 'github-cli-auth']],
    ]);

    // Templates that only match in their description don't move the resources
    const weak = Browser.view('all', 'git',
      { popular: [], searched: true, templates: [template('kubernetes-sre')], total: 1 },
      { popular: [], resources: gitResources, searched: true });
    expect(names(weak)).toEqual([['Resources', gitResources.map((r) => r.type)], ['Templates', ['kubernetes-sre']]]);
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

  it('lists the 3 most recent setups first on the All tab, the default one first', () => {
    const view = Browser.view('all', '', templates, resources, SetupCatalog.search(allSetups, ''));
    expect(names(view)[0]).toEqual(['Your setups', ['Work laptop', 'Scratch', 'Home Mac']]);
    expect(view.footer).toBe('tab to see every setup, template and resource');
  });

  it('puts matching setups above the other matches', () => {
    const view = Browser.view('all', 'mac', { ...templates, searched: true, templates: [template('macos-dock')] },
      resources, SetupCatalog.search(allSetups, 'mac'));
    expect(names(view)).toEqual([['Your setups', ['Home Mac']], ['Templates', ['macos-dock']]]);
  });

  it('splits the Your setups tab into the user\'s own and the shared ones', () => {
    expect(names(Browser.view('setup', '', null, null, SetupCatalog.search(allSetups, '')))).toEqual([
      ['Yours', ['Work laptop', 'Scratch', 'Home Mac', 'Linux box']],
      ['Shared with you', ['Acme backend']],
    ]);
  });

  it('tells logged out users how to see their setups', () => {
    expect(Browser.view('all', '', templates, resources, null, { loginHint: true }).footer).toBe(LOGIN_HINT);
  });
});

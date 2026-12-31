/**
 * Uploads the core config blocks of the CLI (project, template, variable, notice) to the resource library, the
 * same registry tables the default plugin's deploy writes its resources to. The dashboard editor and the agent then
 * find, validate and complete them like any other resource. Core blocks are handled by the CLI itself and never sent
 * to a plugin; they are listed under the default plugin, like `project` already is.
 *
 * Schemas come from @codifycli/schemas: bump it first when a schema changes. Default and example configs are in
 * ./core-resources.ts.
 *
 * The registry is in D1 (codify-infrastructure d1/registry), written through the Codify API with the template sync key.
 *
 * Usage (TEMPLATE_SYNC_API_KEY from the environment or .env; CODIFY_API_URL overrides the API):
 *   npm run upload:core-resources                 # stable resources
 *   npm run upload:core-resources -- --prerelease # beta resources
 *   npm run upload:core-resources -- --dry-run    # print the rows, upload nothing
 * Set REINDEX_API_KEY to refresh the search embeddings afterwards.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { CORE_RESOURCES, parameterType, readCoreReadme, toRegistrySchema } from './core-resources.js';

const PLUGIN_NAME = 'default';
const OPERATING_SYSTEMS = ['Darwin', 'Linux'];
const REINDEX_URL = 'https://api.codifycli.com/v1/embeddings/reindex';

const { values: flags } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    prerelease: { type: 'boolean', default: false },
  },
});
const prerelease = flags.prerelease!;
const dryRun = flags['dry-run']!;

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const rows = CORE_RESOURCES.map((resource) => {
  const schema = toRegistrySchema(resource.schema);
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const readme = readCoreReadme(resource.type);

  return {
    // Same columns and encoding as default-plugin/scripts/deploy.ts
    resource: {
      type: resource.type,
      schema: JSON.stringify(schema),
      documentation_url: readme.url,
      // Registry pages (codifycli.com/resources and the dashboard) and the agent's search. No category: core blocks
      // are only listed under All, not in a category or with the popular resources
      readme: readme.body,
      description: resource.description,
      keywords: resource.keywords,
      allow_multiple: resource.allowMultiple,
      os: OPERATING_SYSTEMS,
      default_config: JSON.stringify(resource.defaultConfig),
      example_config_1: JSON.stringify(resource.exampleConfigs.example1),
      example_config_2: resource.exampleConfigs.example2 ? JSON.stringify(resource.exampleConfigs.example2) : null,
    },
    parameters: Object.entries(properties)
      .filter(([name]) => name !== 'type')
      .map(([name, property]) => ({
        name,
        type: parameterType(property),
        schema: property,
        is_sensitive: false,
      })),
  };
});

if (dryRun) {
  console.log(JSON.stringify(rows, null, 2));
  process.exit(0);
}

const apiUrl = process.env.CODIFY_API_URL || 'https://api.codifycli.com';
const apiKey = process.env.TEMPLATE_SYNC_API_KEY;
if (!apiKey) {
  throw new Error('TEMPLATE_SYNC_API_KEY must be set (environment or .env, from codify-infrastructure/scripts/deploy-secrets)');
}

console.log(`Uploading core resources ${rows.map((r) => r.resource.type).join(', ')} (prerelease=${prerelease})`);
const response = await fetch(`${apiUrl}/v1/registry/plugins/${PLUGIN_NAME}/resources?channel=${prerelease ? 'beta' : 'stable'}`, {
  method: 'PUT',
  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ resources: rows.map(({ parameters, resource }) => ({ ...resource, parameters })) }),
});
if (!response.ok) {
  throw new Error(`Uploading the core resources failed (HTTP ${response.status}): ${await response.text()}`);
}

console.log(`Uploaded ${rows.length} core resources: ${rows.map((r) => r.resource.type).join(', ')}`);

// The search embeddings of the agent are built from the registry
const reindexKey = process.env.REINDEX_API_KEY;
if (reindexKey) {
  console.log('Triggering vector reindex...');
  const response = await fetch(REINDEX_URL, { method: 'POST', headers: { Authorization: `Bearer ${reindexKey}` } });
  console.log(response.ok ? 'Reindex complete' : `Reindex failed: ${response.status} ${await response.text()}`);
} else {
  console.log('REINDEX_API_KEY not set: skipping the search reindex');
}

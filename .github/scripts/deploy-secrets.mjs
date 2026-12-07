#!/usr/bin/env node
// Loads deploy secrets in a GitHub Actions job and copies them to Cloudflare Workers.
//
// The secrets come from the DEPLOY_SECRETS environment variable: a JSON object of KEY -> value, set by
// codify-infrastructure/scripts/deploy-secrets/sync.mjs as the DEPLOY_SECRETS / DEPLOY_SECRETS_STAGING repository secrets.
// The same file is copied into every repo that deploys; change it in codify-infrastructure first.
//
// Keys: `NAME` is required, `NAME?` is optional (skipped when missing), `TARGET=SOURCE` reads SOURCE and uses it as
// TARGET (e.g. CLOUDFLARE_API_TOKEN=CLOUDFLARE_DEPLOY_API_TOKEN).
//
//   node deploy-secrets.mjs env KEY...
//     Exports the keys to the following steps of the job ($GITHUB_ENV).
//   node deploy-secrets.mjs cloudflare <worker name> [--prune] KEY...
//     Sets the keys as secrets of the Worker. Secrets the Worker has but the list doesn't are reported, and deleted
//     with --prune. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
//
// Values are never printed. Every value is masked in the job's logs when the script starts.

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Newer than the projects' own wrangler: only used for `secret bulk` / `secret list`
const WRANGLER = 'wrangler@4.171.0';

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function loadSecrets() {
  const raw = process.env.DEPLOY_SECRETS;
  if (!raw) {
    fail('DEPLOY_SECRETS is empty. Run codify-infrastructure/scripts/deploy-secrets/sync.mjs to set this repository\'s deploy secrets.');
  }

  let secrets;
  try {
    secrets = JSON.parse(raw);
  } catch {
    fail('DEPLOY_SECRETS is not valid JSON. Set it with codify-infrastructure/scripts/deploy-secrets/sync.mjs.');
  }

  // GitHub only masks the whole DEPLOY_SECRETS value, not the values inside it
  for (const value of Object.values(secrets)) {
    for (const line of String(value).split(/\r?\n/)) {
      if (line.trim().length >= 6) {
        console.log(`::add-mask::${line}`);
      }
    }
  }

  return secrets;
}

/** KEY, KEY? and TARGET=SOURCE -> { name, value } of the keys that are set */
function select(secrets, specs) {
  const missing = [];
  const selected = [];

  for (const spec of specs) {
    const optional = spec.endsWith('?');
    const [target, source = target] = spec.replace(/\?$/, '').split('=');
    const value = secrets[source];

    if (value === undefined || value === '') {
      if (!optional) {
        missing.push(source);
      }

      continue;
    }

    selected.push({ name: target, value: String(value) });
  }

  if (missing.length > 0) {
    fail(`Missing deploy secrets: ${missing.join(', ')}. Add them to the deploy .env and run codify-infrastructure/scripts/deploy-secrets/sync.mjs.`);
  }

  return selected;
}

function exportEnv(secrets, specs) {
  const file = process.env.GITHUB_ENV;
  if (!file) {
    fail('GITHUB_ENV is not set: run this in a GitHub Actions job.');
  }

  for (const { name, value } of select(secrets, specs)) {
    const delimiter = `EOF_${Math.random().toString(36).slice(2)}`;
    appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
    console.log(`Loaded ${name}`);
  }
}

function wrangler(args, input) {
  const result = spawnSync('npx', ['--yes', WRANGLER, ...args], {
    // Outside the repo so wrangler doesn't pick up its config file
    cwd: tmpdir(),
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  if (result.status !== 0) {
    fail(`wrangler ${args[0]} ${args[1]} failed (exit code ${result.status})`);
  }

  return result.stdout;
}

function syncCloudflare(secrets, worker, specs) {
  if (!worker) {
    fail('Usage: deploy-secrets.mjs cloudflare <worker name> [--prune] KEY...');
  }

  const prune = specs.includes('--prune');
  const desired = select(secrets, specs.filter((spec) => spec !== '--prune'));
  const desiredNames = new Set(desired.map(({ name }) => name));

  // JSON, not .env: wrangler expands $VAR in .env values
  const dir = mkdtempSync(path.join(tmpdir(), 'deploy-secrets-'));
  const file = path.join(dir, 'secrets.json');
  const write = (object) => writeFileSync(file, JSON.stringify(object), { mode: 0o600 });

  try {
    // Skip anything wrangler prints before the JSON (warnings, banner)
    const listed = wrangler(['secret', 'list', '--name', worker, '--format', 'json']);
    const existing = JSON.parse(listed.slice(Math.max(listed.indexOf('['), 0)) || '[]')
      .map(({ name }) => name);
    const extra = existing.filter((name) => !desiredNames.has(name));

    if (desired.length > 0) {
      write(Object.fromEntries(desired.map(({ name, value }) => [name, value])));
      wrangler(['secret', 'bulk', file, '--name', worker]);
      console.log(`Set ${desired.length} secrets on ${worker}: ${[...desiredNames].join(', ')}`);
    }

    if (extra.length > 0 && prune) {
      write(Object.fromEntries(extra.map((name) => [name, null])));
      wrangler(['secret', 'bulk', file, '--name', worker]);
      console.log(`Deleted secrets of ${worker} that aren't in the list: ${extra.join(', ')}`);
    } else if (extra.length > 0) {
      console.log(`::warning::${worker} has secrets that aren't managed by this workflow: ${extra.join(', ')}. `
        + 'Add them to the deploy .env and the workflow, or delete them from the Worker.');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const [command, ...rest] = process.argv.slice(2);
const secrets = loadSecrets();

if (command === 'env') {
  exportEnv(secrets, rest);
} else if (command === 'cloudflare') {
  syncCloudflare(secrets, rest[0], rest.slice(1));
} else {
  fail('Usage: deploy-secrets.mjs env KEY... | cloudflare <worker name> [--prune] KEY...');
}

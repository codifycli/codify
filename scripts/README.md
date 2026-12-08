## Release workflow

Actions > Release > Run workflow builds, signs, notarizes and uploads the CLI on a macOS runner (the same scripts as
`npm run deploy`), from any branch. Inputs: the version to release as (empty: `package.json`'s), the channel to promote
to (`none`, `beta`, `stable`; stable refuses prereleases), whether to create the tag `v<version>` (releases from
main only; checked before the build, created once the release succeeds) and whether to upload the core resources too.

From a pull request, comment `/release <version> [none|beta|stable]` (e.g. `/release 2.1.0-beta.1 beta`):
`release-comment.yaml` runs the Release workflow on the pull request's branch and replies with a link to the run.
Only for people with write access and branches of this repository (not forks). Its credentials
come from the `DEPLOY_SECRETS` repository secret, set with `codify-infrastructure/scripts/deploy-secrets/sync.mjs`.

## Notarize script

Locally: set up the `notary-tool` keychain profile first (see notion). The Release workflow uses an App Store Connect
API key instead (`APPLE_NOTARY_KEY_FILE`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID`). Fails when Apple doesn't
accept a package; the log is printed above the error.

## Upload

Set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (and `AWS_S3_ENDPOINT`, `AWS_REGION` for a bucket outside AWS) in
the environment or the .env file. Uploads don't change what users get: promote the version to a channel with
`oclif promote` (or the Release workflow's channel input).

## Upload core resources

Uploads the CLI's core config blocks (`project`, `template`, `variable`, `notice`) to the resource library (the
registry tables the default plugin's deploy writes to), so the dashboard editor and the agent can find them. Schemas
come from `@codifycli/schemas`; default and example configs are in `core-resources.ts`.

Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (environment or `.env`), and optionally `REINDEX_API_KEY`.

```bash
npm run upload:core-resources -- --dry-run      # print the rows only
npm run upload:core-resources                   # stable
npm run upload:core-resources -- --prerelease   # beta
```

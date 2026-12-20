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

## Homebrew formula

`homebrew-formula.ts` writes `Formula/codify.rb` for the tap `codifycli/homebrew-tap` (`brew install codifycli/tap/codify`).
It points at the release's tarballs on releases.codifycli.com and reads their sha256 from the buildmanifests oclif
uploaded with them:

```bash
node scripts/homebrew-formula.ts --channel stable --out ../homebrew-tap/Formula/codify.rb
node scripts/homebrew-formula.ts --version 2.1.0 --sha 153e2ae
```

The Release workflow runs it when promoting to stable (homebrew input) and pushes the formula to the tap with the
`HOMEBREW_TAP_TOKEN` deploy secret. Homebrew updates those installs: the formula's wrapper sets
`CODIFY_DISABLE_AUTOUPDATE`, `CODIFY_REDIRECTED` (ignore versions a `codify update` left in `~/.local/share/codify`),
`CODIFY_UPDATE_INSTRUCTIONS` (`codify update` prints it and does nothing) and `CODIFY_UPDATE_COMMAND` (named by the
update notice).

## apt repository

`apt-repo.ts` builds the apt repository at releases.codifycli.com/apt: a `.deb` for amd64 and arm64, made from the
release's Linux tarballs (checked against their buildmanifests), and a signed index. The Release workflow runs it when
promoting to stable (apt input), signs with a key used only for the apt repository (`APT_GPG_PRIVATE_KEY_BASE64`,
`APT_GPG_KEY_ID`, `APT_GPG_PASSPHRASE` deploy secrets: users install what it signs as root, and replacing it means every
user downloads the new public key) and uploads it to the releases bucket under `apt/`.
Needs dpkg-deb and gpg, so it runs on Linux:

```bash
node scripts/apt-repo.ts --version 2.1.1 --sha abc1234 --out .build/apt --gpg-key <key id>
```

Users set it up with one line, `apt-setup.sh` (uploaded to `apt/setup.sh` by the same job, with every stable release):

```bash
wget -qO- https://releases.codifycli.com/apt/setup.sh | sudo bash
```

It adds the key and the source, updates only the Codify source (another broken repository doesn't stop it) and installs
the package. Running it again is safe. The steps by hand:

```bash
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://releases.codifycli.com/apt/codify.gpg | sudo tee /etc/apt/keyrings/codify.gpg > /dev/null
echo "deb [signed-by=/etc/apt/keyrings/codify.gpg] https://releases.codifycli.com/apt stable main" | sudo tee /etc/apt/sources.list.d/codify.list
sudo apt update && sudo apt install codify
```

The package puts the tarball in `/usr/lib/codify` and a `/usr/bin/codify` wrapper that sets the same variables as the
Homebrew formula, so apt updates it (`sudo apt update && sudo apt install codify`). The index lists only the latest
release; older `.deb`s stay in `pool/`. A CLI installed with `install.sh` (`/usr/local/bin/codify`) comes first on the
PATH: remove it (`scripts/uninstall.sh`) when switching to apt.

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

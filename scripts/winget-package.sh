#!/bin/bash
# Makes the zips the winget package installs (Release workflow, `windows` job), from the Windows tarballs scripts/pkg.ts
# built in .build/dist:
#
#   bin/codify.exe          the launcher (winget links `codify` to it)
#   current                 the version below
#   launcher.env            turns off the self-update: winget updates this install (`notUpdatable`, like Homebrew's)
#   <version>-<sha>/        the tarball's contents
#
# Usage: scripts/winget-package.sh <version> <sha> <out dir>
set -euo pipefail

version="$1"
sha="$2"
out="$3"
package_id="${WINGET_PACKAGE_ID:-CodifyCLI.Codify}"

mkdir -p "$out"
out="$(cd "$out" && pwd)"

for arch in x64 arm64; do
  tarball=".build/dist/codify-v$version-$sha-win32-$arch.tar.gz"
  [ -f "$tarball" ] || { echo "winget-package.sh: $tarball is missing" >&2; exit 1; }

  stage="$(mktemp -d)"
  mkdir -p "$stage/bin" "$stage/$version-$sha"
  tar -xzf "$tarball" -C "$stage/$version-$sha" --strip-components 1
  cp "$stage/$version-$sha/bin/codify.exe" "$stage/bin/codify.exe"
  printf '%s' "$version-$sha" > "$stage/current"
  printf '%s\r\n' \
    'CODIFY_DISABLE_AUTOUPDATE=1' \
    "CODIFY_UPDATE_COMMAND=winget upgrade $package_id" \
    "CODIFY_UPDATE_INSTRUCTIONS=Codify was installed with winget. Run winget upgrade $package_id to update it." \
    > "$stage/launcher.env"

  (cd "$stage" && zip -qr -X "$out/codify-v$version-win32-$arch.zip" .)
  rm -rf "$stage"
  echo "$out/codify-v$version-win32-$arch.zip"
done

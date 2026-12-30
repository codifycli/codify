#!/bin/bash
# Runs via the `pretarball` npm script inside oclif's packing workspace (.build/tmp/codify), after oclif has installed
# production dependencies there and before it builds each target. Changes to node_modules must happen here: oclif
# re-installs dependencies into this workspace, so edits to .build/node_modules never reach the tarballs.
#
# oclif runs it once for all the targets of a `pack tarballs`, so scripts/pkg.ts packs macOS and Linux together and each
# Windows target on its own, with CODIFY_PACK_TARGET naming the Windows one (win32-x64, win32-arm64).
set -e

root="$(cd "$(dirname "$0")/.." && pwd)"
target="${CODIFY_PACK_TARGET:-}"

case "$target" in
  win32-*)
    arch="${target#win32-}"
    # node-pty bundles prebuilt binaries for every platform: keep this target's (and its ConPTY build), drop the debug
    # symbols (~10MB)
    for dir in node_modules/node-pty/prebuilds/*; do
      [ "$(basename "$dir")" = "win32-$arch" ] || rm -rf "$dir"
    done
    rm -f node_modules/node-pty/prebuilds/win32-"$arch"/*.pdb
    for dir in node_modules/node-pty/third_party/conpty/*/*; do
      [ "$(basename "$dir")" = "win10-$arch" ] || rm -rf "$dir"
    done

    # npm's .bin links: nothing runs them, and Windows can't unpack a symlink without Developer Mode or admin rights
    # (tar.exe stops with "Can't create" and the install fails)
    rm -rf node_modules/.bin
    find . -type l -print -delete | sed 's/^/pretarball.sh: removed symlink /' >&2

    # The launcher (windows/launcher): the install script and the updater copy it to the client's bin folder
    launcher="$root/windows/launcher/dist/codify-$arch.exe"
    if [ -f "$launcher" ]; then
      cp "$launcher" bin/codify.exe
    elif [ -n "${CODIFY_REQUIRE_LAUNCHER:-}" ]; then
      echo "pretarball.sh: $launcher is missing (build it with windows/launcher/build.sh)" >&2
      exit 1
    else
      echo "pretarball.sh: warning: $launcher is missing, the $target tarball has no launcher" >&2
    fi
    ;;

  *)
    # No tarball of this run targets Windows: remove the Windows prebuilds (~23MB) and the ConPTY binaries it ships for
    # Windows (~2MB)
    rm -rf node_modules/node-pty/prebuilds/win32-* node_modules/node-pty/third_party/conpty
    "$(dirname "$0")/codesign.sh"
    ;;
esac

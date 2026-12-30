# codify.exe (the Windows launcher)

`codify.exe` is what users run on Windows. It is a small Go program that starts the installed version of the CLI:

```
%LOCALAPPDATA%\codify\client\
  bin\codify.exe        this launcher (the folder on the user's PATH)
  current               the active version, ex: 2.2.0-1a2b3c4
  2.2.0-1a2b3c4\        a version: bin\node.exe, bin\run.js, dist\, node_modules\
  launcher.env          optional KEY=VALUE lines added to the environment
```

It reads `current`, runs `<version>\bin\node.exe <version>\bin\run.js` with the arguments it was given exactly as
typed, passes stdin, stdout and stderr through (the CLI gets the console, so raw mode and colors work) and exits with the
CLI's exit code. It sets `CODIFY_BINPATH` (the updater and the update notice only run for installed CLIs),
`CODIFY_REDIRECTED` and `CODIFY_OCLIF_CLIENT_HOME` (where the updater installs the next version). Ctrl+C reaches every
process of the console, so the launcher ignores it and waits for the CLI to exit.

`launcher.env` is for installs that a package manager updates: the winget package has one with
`CODIFY_DISABLE_AUTOUPDATE`, `CODIFY_UPDATE_INSTRUCTIONS` and `CODIFY_UPDATE_COMMAND`, like the Homebrew formula's
wrapper.

The launcher never changes between versions: `codify update` downloads a version next to the others and replaces
`current` (written to a temporary file, then renamed over it), so a running launcher is never rewritten.

## Why not a .cmd shim

On macOS and Linux the launcher is a shell script that the updater replaces. On Windows that doesn't work:

- `cmd.exe` reads a running batch file by byte offset, line by line, as it runs it. The update runs from inside the
  shim (`codify update`), so rewriting the shim makes `cmd` continue at its old offset in the new contents and run
  half a line. A new file renamed over it isn't enough either: the file is opened again for each line.
- A `.cmd` asks "Terminate batch job (Y/N)?" after Ctrl+C and loses the exit code in some cases.
- PowerShell and other programs that start `codify` look for an `.exe` first, and an `.exe` can be signed.

## Building

```
./build.sh          # dist/codify-x64.exe and dist/codify-arm64.exe (Go cross-compiles from any OS)
go test ./...       # the command line, version and launcher.env handling
```

`scripts/pkg.ts` packs each Windows target with `CODIFY_PACK_TARGET`, and `scripts/pretarball.sh` copies the matching
launcher into the tarball as `bin\codify.exe`; the install script copies it to the client's `bin` folder. The Release
workflow builds it on a Windows runner and signs it with Azure Trusted Signing before packing.

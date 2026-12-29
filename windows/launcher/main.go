// The codify.exe launcher for Windows. See README.md for why it exists.
//
// Layout it expects (the client root, %LOCALAPPDATA%\codify\client by default):
//
//	bin\codify.exe        this program
//	current               the active version: the name of a folder next to it (2.2.0-1a2b3c4)
//	2.2.0-1a2b3c4\bin\    node.exe and run.js of that version
//	launcher.env          optional KEY=VALUE lines added to the environment (a package manager's install)
//
// It starts <version>\bin\node.exe <version>\bin\run.js with the arguments it was given, and passes stdio and the exit
// code through. Run from inside a version folder (<version>\bin\codify.exe, as in the tarball), it starts that version.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
)

func main() {
	os.Exit(run())
}

func run() int {
	exe, err := os.Executable()
	if err != nil {
		return fail("can't find where codify.exe is: %v", err)
	}

	// winget and others link to the launcher: the client root is next to the real file
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}

	root := filepath.Dir(filepath.Dir(exe))
	versionDir, err := findVersion(root, filepath.Dir(exe))
	if err != nil {
		return fail("%v. Reinstall Codify: irm https://codifycli.com/install.ps1 | iex", err)
	}

	node := filepath.Join(versionDir, "bin", "node.exe")
	script := filepath.Join(versionDir, "bin", "run.js")

	env := os.Environ()
	env = append(env, readEnvFile(filepath.Join(root, "launcher.env"))...)
	env = append(env,
		"CODIFY_BINPATH="+exe,
		"CODIFY_REDIRECTED=1",
		// The updater installs next versions here and rewrites `current`
		"CODIFY_OCLIF_CLIENT_HOME="+root,
	)

	cmd := exec.Command(node)
	setCommandLine(cmd, node, script)
	cmd.Env = env
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr

	// Ctrl+C reaches every process of the console: the CLI handles it, the launcher waits for the CLI to exit
	interrupts := make(chan os.Signal, 1)
	signal.Notify(interrupts, os.Interrupt)
	go func() {
		for range interrupts {
		}
	}()

	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode()
		}

		return fail("can't start %s: %v", node, err)
	}

	return 0
}

// findVersion is the folder of the version to run: the one named in <root>\current, else the folder the launcher is
// in when it is a version's bin folder (the tarball's own copy).
func findVersion(root, binDir string) (string, error) {
	contents, err := os.ReadFile(filepath.Join(root, "current"))
	if err == nil {
		version := strings.TrimSpace(string(contents))
		if version == "" || strings.ContainsAny(version, `/\:`) || version == "." || version == ".." {
			return "", fmt.Errorf("%s doesn't name a version", filepath.Join(root, "current"))
		}

		dir := filepath.Join(root, version)
		if _, err := os.Stat(filepath.Join(dir, "bin", "run.js")); err != nil {
			return "", fmt.Errorf("version %s isn't installed in %s", version, root)
		}

		return dir, nil
	}

	if _, err := os.Stat(filepath.Join(binDir, "run.js")); err == nil {
		return filepath.Dir(binDir), nil
	}

	return "", fmt.Errorf("can't find the version to run in %s", filepath.Join(root, "current"))
}

// readEnvFile reads KEY=VALUE lines; blank lines and lines starting with # are skipped. A missing file is no lines.
func readEnvFile(path string) []string {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()

	var lines []string
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(strings.TrimPrefix(scanner.Text(), "\ufeff"))
		if line == "" || strings.HasPrefix(line, "#") || !strings.Contains(line, "=") || strings.HasPrefix(line, "=") {
			continue
		}

		lines = append(lines, line)
	}

	return lines
}

func fail(format string, args ...any) int {
	fmt.Fprintf(os.Stderr, "codify: "+format+"\n", args...)
	return 1
}

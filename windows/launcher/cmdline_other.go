//go:build !windows

package main

import (
	"os"
	"os/exec"
)

// setCommandLine: outside Windows (tests, development) the arguments are passed one by one
func setCommandLine(cmd *exec.Cmd, node, script string) {
	cmd.Args = append([]string{node, script}, os.Args[1:]...)
}

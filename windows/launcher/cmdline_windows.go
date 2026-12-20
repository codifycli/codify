//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

// setCommandLine passes the launcher's command line on as it was typed
func setCommandLine(cmd *exec.Cmd, node, script string) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: childCommandLine(node, script, syscall.UTF16ToString(commandLine())),
	}
}

func commandLine() []uint16 {
	pointer := syscall.GetCommandLine()
	var chars []uint16
	for i := 0; ; i++ {
		c := *(*uint16)(unsafeAdd(pointer, i))
		if c == 0 {
			return chars
		}
		chars = append(chars, c)
	}
}

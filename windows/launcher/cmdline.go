package main

import "strings"

// argumentsAfterProgram returns the part of a Windows command line after the program name, exactly as typed, following
// the rules Windows uses for the first argument: quoted up to the next quote, else up to the first space or tab.
func argumentsAfterProgram(commandLine string) string {
	if strings.HasPrefix(commandLine, `"`) {
		if end := strings.Index(commandLine[1:], `"`); end >= 0 {
			return strings.TrimLeft(commandLine[end+2:], " \t")
		}

		return ""
	}

	if end := strings.IndexAny(commandLine, " \t"); end >= 0 {
		return strings.TrimLeft(commandLine[end:], " \t")
	}

	return ""
}

// childCommandLine is the command line that runs node with the script, then the launcher's own arguments unchanged
// (re-quoting them could change what Node reads)
func childCommandLine(node, script, commandLine string) string {
	line := escapeArg(node) + " " + escapeArg(script)
	if rest := argumentsAfterProgram(commandLine); rest != "" {
		line += " " + rest
	}

	return line
}

// escapeArg quotes an argument the way Windows programs parse it (a port of syscall.EscapeArg, which only builds on
// Windows): backslashes before a quote are doubled and the quote escaped, backslashes before the closing quote doubled.
func escapeArg(s string) string {
	if s == "" {
		return `""`
	}

	if !strings.ContainsAny(s, " \t\"") {
		return s
	}

	var b strings.Builder
	b.WriteByte('"')
	slashes := 0
	for _, c := range s {
		switch c {
		case '\\':
			slashes++
		case '"':
			b.WriteString(strings.Repeat("\\", slashes+1))
			slashes = 0
		default:
			slashes = 0
		}

		b.WriteRune(c)
	}

	b.WriteString(strings.Repeat("\\", slashes))
	b.WriteByte('"')
	return b.String()
}

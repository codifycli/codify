package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestArgumentsAfterProgram(t *testing.T) {
	cases := map[string]string{
		`codify`:          ``,
		`codify apply -y`: `apply -y`,
		`"C:\Program Files\codify.exe" install "a b"`: `install "a b"`,
		`C:\codify\bin\codify.exe   --version`:        `--version`,
		`"unterminated`:                               ``,
	}

	for input, expected := range cases {
		if got := argumentsAfterProgram(input); got != expected {
			t.Errorf("argumentsAfterProgram(%q) = %q, expected %q", input, got, expected)
		}
	}
}

func TestChildCommandLine(t *testing.T) {
	got := childCommandLine(`C:\Users\A B\codify\2.0.0\bin\node.exe`, `C:\Users\A B\codify\2.0.0\bin\run.js`, `codify install "my template"`)
	expected := `"C:\Users\A B\codify\2.0.0\bin\node.exe" "C:\Users\A B\codify\2.0.0\bin\run.js" install "my template"`
	if got != expected {
		t.Errorf("got %q", got)
	}
}

func TestEscapeArg(t *testing.T) {
	cases := map[string]string{
		``:           `""`,
		`plain`:      `plain`,
		`a b`:        `"a b"`,
		`a"b`:        `"a\"b"`,
		`a\"b`:       `"a\\\"b"`,
		`C:\dir\ x\`: `"C:\dir\ x\\"`,
	}

	for input, expected := range cases {
		if got := escapeArg(input); got != expected {
			t.Errorf("escapeArg(%q) = %q, expected %q", input, got, expected)
		}
	}
}

func TestFindVersion(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	version := filepath.Join(root, "2.0.0-abc1234", "bin")
	must(t, os.MkdirAll(bin, 0o755))
	must(t, os.MkdirAll(version, 0o755))
	must(t, os.WriteFile(filepath.Join(version, "run.js"), nil, 0o644))

	if _, err := findVersion(root, bin); err == nil {
		t.Fatal("expected an error without a current file")
	}

	must(t, os.WriteFile(filepath.Join(root, "current"), []byte("2.0.0-abc1234\r\n"), 0o644))
	dir, err := findVersion(root, bin)
	if err != nil || dir != filepath.Join(root, "2.0.0-abc1234") {
		t.Fatalf("got %q, %v", dir, err)
	}

	must(t, os.WriteFile(filepath.Join(root, "current"), []byte(`..\..\evil`), 0o644))
	if _, err := findVersion(root, bin); err == nil {
		t.Fatal("expected an error for a path in current")
	}

	// The launcher inside a version folder runs that version
	must(t, os.Remove(filepath.Join(root, "current")))
	dir, err = findVersion(filepath.Join(root, "2.0.0-abc1234"), version)
	if err != nil || dir != filepath.Join(root, "2.0.0-abc1234") {
		t.Fatalf("got %q, %v", dir, err)
	}
}

func TestReadEnvFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "launcher.env")
	must(t, os.WriteFile(file, []byte("\ufeff# winget\r\nCODIFY_DISABLE_AUTOUPDATE=1\r\n\r\n=bad\r\nnot a line\r\nCODIFY_UPDATE_COMMAND=winget upgrade codify\r\n"), 0o644))
	got := readEnvFile(file)
	expected := []string{"CODIFY_DISABLE_AUTOUPDATE=1", "CODIFY_UPDATE_COMMAND=winget upgrade codify"}
	if !reflect.DeepEqual(got, expected) {
		t.Errorf("got %q", got)
	}

	if readEnvFile(filepath.Join(t.TempDir(), "missing")) != nil {
		t.Error("expected no lines for a missing file")
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

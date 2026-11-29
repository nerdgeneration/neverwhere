//go:build !windows

package main

// Stand-ins so that the platform-independent parts (and their tests) build
// and run on non-Windows systems. Only the command-line modes are usable.

import (
	"errors"
	"fmt"
	"io"
	"os"
)

func cliOutput() io.Writer { return os.Stdout }

func runTray(*App) int {
	fmt.Fprintln(os.Stderr, "the tray application only runs on Windows; use --once, --status or --link")
	return 2
}

func openInShell(string) error { return errors.New("not supported on this platform") }

func wowProcessPaths() (paths []string, unreadable int) { return nil, 0 }

func registryInstallPath() string { return "" }

func autostartEnabled() bool { return false }

func iconSelfTest() string { return "n/a (not Windows)" }

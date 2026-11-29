//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestShortcutRoundTrip(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), shortcutName)
	if err := writeShortcut(path, exe); err != nil {
		t.Fatalf("writeShortcut: %v", err)
	}
	if st, err := os.Stat(path); err != nil || st.Size() == 0 {
		t.Fatalf("shortcut not written: %v", err)
	}
	got, err := shortcutTarget(path)
	if err != nil {
		t.Fatalf("shortcutTarget: %v", err)
	}
	if !strings.EqualFold(got, exe) {
		t.Fatalf("shortcut points at %q, want %q", got, exe)
	}
}

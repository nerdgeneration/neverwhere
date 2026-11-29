//go:build windows

package main

import (
	"fmt"
	"io"
	"os"
	"syscall"
	"unsafe"
)

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	user32   = syscall.NewLazyDLL("user32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")

	procAttachConsole = kernel32.NewProc("AttachConsole")
	procCreateMutexW  = kernel32.NewProc("CreateMutexW")
	procShellExecuteW = shell32.NewProc("ShellExecuteW")
)

const (
	attachParentProcess = ^uintptr(0) // ATTACH_PARENT_PROCESS (DWORD -1)
	swShowNormal        = 1
	errorAlreadyExists  = syscall.Errno(183)
)

// utf16Ptr converts s for a Win32 call; strings with NUL bytes become empty.
func utf16Ptr(s string) *uint16 {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		p, _ = syscall.UTF16PtrFromString("")
	}
	return p
}

// cliOutput returns where command-line output should go. The executable is
// built for the GUI subsystem, so it has no console of its own: use the
// redirected/inherited stdout when there is one, otherwise borrow the parent
// process' console (running from cmd.exe or PowerShell).
func cliOutput() io.Writer {
	if h, err := syscall.GetStdHandle(syscall.STD_OUTPUT_HANDLE); err == nil && h != 0 && h != syscall.InvalidHandle {
		if t, _ := syscall.GetFileType(h); t != syscall.FILE_TYPE_UNKNOWN {
			return os.Stdout
		}
	}
	if ok, _, _ := procAttachConsole.Call(attachParentProcess); ok != 0 {
		if f, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
			fmt.Fprintln(f) // the shell prompt was already printed; start on a new line
			return f
		}
	}
	return io.Discard // everything still goes to the log file
}

// acquireSingleInstance creates the named mutex that marks the running tray
// instance. It returns false when another instance already holds it.
func acquireSingleInstance() bool {
	h, _, err := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(utf16Ptr(`Local\`+appName+`.SingleInstance`))))
	if h == 0 {
		return true // could not create the mutex at all; don't block startup
	}
	// The handle is intentionally kept open for the life of the process.
	return err != errorAlreadyExists
}

// openInShell opens a URL or file with its default application.
func openInShell(target string) error {
	r, _, _ := procShellExecuteW.Call(0,
		uintptr(unsafe.Pointer(utf16Ptr("open"))),
		uintptr(unsafe.Pointer(utf16Ptr(target))),
		0, 0, swShowNormal)
	if r <= 32 {
		return fmt.Errorf("ShellExecute failed with code %d", r)
	}
	return nil
}

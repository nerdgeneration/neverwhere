//go:build windows

package main

// "Start with Windows" is an ordinary shortcut in the user's Startup folder,
// the same thing a person would create by hand. It is visible in Explorer
// (shell:startup) and in Task Manager's Startup tab, and deleting it there
// turns the option off.

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

var (
	ole32                = syscall.NewLazyDLL("ole32.dll")
	procCoInitializeEx   = ole32.NewProc("CoInitializeEx")
	procCoUninitialize   = ole32.NewProc("CoUninitialize")
	procCoCreateInstance = ole32.NewProc("CoCreateInstance")

	clsidShellLink  = syscall.GUID{Data1: 0x00021401, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidIShellLinkW  = syscall.GUID{Data1: 0x000214F9, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidIPersistFile = syscall.GUID{Data1: 0x0000010B, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
)

const (
	shortcutName = "Neverwhere Uploader.lnk"

	coinitApartmentThreaded = 0x2
	clsctxInprocServer      = 0x1
	rpcEChangedMode         = 0x80010106

	// Method slots in the COM interface tables.
	comQueryInterface = 0
	comRelease        = 2
	linkGetPath       = 3
	linkSetDescr      = 7
	linkSetWorkDir    = 9
	linkSetPath       = 20
	fileLoad          = 5
	fileSave          = 6
)

func shortcutPath() (string, error) {
	appData := os.Getenv("APPDATA")
	if appData == "" {
		return "", errors.New("APPDATA is not set")
	}
	return filepath.Join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", shortcutName), nil
}

// comCall invokes method number slot of a COM object.
func comCall(obj unsafe.Pointer, slot int, args ...uintptr) error {
	// A COM object starts with a pointer to its table of method addresses.
	vtbl := *(**[32]uintptr)(obj)
	hr, _, _ := syscall.SyscallN(vtbl[slot], append([]uintptr{uintptr(obj)}, args...)...)
	if int32(hr) < 0 {
		return fmt.Errorf("COM call %d failed (0x%08X)", slot, uint32(hr))
	}
	return nil
}

// withShellLink runs fn with a fresh shell link object and its file interface.
func withShellLink(fn func(link, file unsafe.Pointer) error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded)
	if int32(hr) >= 0 {
		defer procCoUninitialize.Call()
	} else if uint32(hr) != rpcEChangedMode {
		return fmt.Errorf("CoInitializeEx failed (0x%08X)", uint32(hr))
	}

	var link, file unsafe.Pointer
	hr, _, _ = procCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsidShellLink)), 0, clsctxInprocServer,
		uintptr(unsafe.Pointer(&iidIShellLinkW)), uintptr(unsafe.Pointer(&link)))
	if int32(hr) < 0 || link == nil {
		return fmt.Errorf("cannot create a shortcut object (0x%08X)", uint32(hr))
	}
	defer comCall(link, comRelease)
	if err := comCall(link, comQueryInterface, uintptr(unsafe.Pointer(&iidIPersistFile)), uintptr(unsafe.Pointer(&file))); err != nil {
		return err
	}
	defer comCall(file, comRelease)
	return fn(link, file)
}

// shortcutTarget returns the program a shortcut file starts.
func shortcutTarget(path string) (string, error) {
	var target string
	err := withShellLink(func(link, file unsafe.Pointer) error {
		if err := comCall(file, fileLoad, uintptr(unsafe.Pointer(utf16Ptr(path))), 0); err != nil {
			return err
		}
		buf := make([]uint16, 1024)
		if err := comCall(link, linkGetPath, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0, 0); err != nil {
			return err
		}
		target = syscall.UTF16ToString(buf)
		return nil
	})
	return target, err
}

// autostartEnabled reports whether the Startup shortcut starts this executable.
func autostartEnabled() bool {
	path, err := shortcutPath()
	if err != nil {
		return false
	}
	if _, err := os.Stat(path); err != nil {
		return false
	}
	exe, err := os.Executable()
	if err != nil {
		return true
	}
	target, err := shortcutTarget(path)
	return err != nil || strings.EqualFold(target, exe)
}

// setAutostart creates or removes the "Start with Windows" shortcut.
func setAutostart(enable bool) error {
	path, err := shortcutPath()
	if err != nil {
		return err
	}
	if !enable {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeShortcut(path, exe)
}

// writeShortcut saves a shortcut at path that starts exe.
func writeShortcut(path, exe string) error {
	return withShellLink(func(link, file unsafe.Pointer) error {
		if err := comCall(link, linkSetPath, uintptr(unsafe.Pointer(utf16Ptr(exe)))); err != nil {
			return err
		}
		if err := comCall(link, linkSetWorkDir, uintptr(unsafe.Pointer(utf16Ptr(filepath.Dir(exe))))); err != nil {
			return err
		}
		if err := comCall(link, linkSetDescr, uintptr(unsafe.Pointer(utf16Ptr("Uploads Neverwhere guild roster data when World of Warcraft closes")))); err != nil {
			return err
		}
		return comCall(file, fileSave, uintptr(unsafe.Pointer(utf16Ptr(path))), 1)
	})
}

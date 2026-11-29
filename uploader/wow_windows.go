//go:build windows

package main

import (
	"strings"
	"syscall"
	"unsafe"
)

const (
	processQueryLimitedInformation = 0x1000
	blizzardRegKey                 = `SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft`
)

var procQueryFullProcessImageNameW = kernel32.NewProc("QueryFullProcessImageNameW")

// wowProcessPaths returns the full image path of every running Wow.exe, plus
// the number of Wow.exe processes whose path could not be read.
func wowProcessPaths() (paths []string, unreadable int) {
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, 0
	}
	defer syscall.CloseHandle(snap)

	var entry syscall.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = syscall.Process32First(snap, &entry); err == nil; err = syscall.Process32Next(snap, &entry) {
		if !strings.EqualFold(syscall.UTF16ToString(entry.ExeFile[:]), wowExeName) {
			continue
		}
		if p := processImagePath(entry.ProcessID); p != "" {
			paths = append(paths, p)
		} else {
			unreadable++
		}
	}
	return paths, unreadable
}

// processImagePath returns the full path of a process' executable, or "".
func processImagePath(pid uint32) string {
	h, err := syscall.OpenProcess(processQueryLimitedInformation, false, pid)
	if err != nil {
		return ""
	}
	defer syscall.CloseHandle(h)

	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	ok, _, _ := procQueryFullProcessImageNameW.Call(uintptr(h), 0,
		uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ok == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:size])
}

// registryInstallPath returns Blizzard's InstallPath value (the folder of
// whichever flavour was installed or run last), or "".
func registryInstallPath() string {
	s, _ := regReadString(syscall.HKEY_LOCAL_MACHINE, blizzardRegKey, "InstallPath")
	return s
}

// regReadString reads a REG_SZ / REG_EXPAND_SZ value.
func regReadString(root syscall.Handle, key, name string) (string, bool) {
	keyPtr, err := syscall.UTF16PtrFromString(key)
	if err != nil {
		return "", false
	}
	namePtr, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return "", false
	}
	var h syscall.Handle
	if err := syscall.RegOpenKeyEx(root, keyPtr, 0, syscall.KEY_QUERY_VALUE, &h); err != nil {
		return "", false
	}
	defer syscall.RegCloseKey(h)

	var typ uint32
	buf := make([]uint16, 2048)
	n := uint32(len(buf) * 2) // bytes
	if err := syscall.RegQueryValueEx(h, namePtr, nil, &typ, (*byte)(unsafe.Pointer(&buf[0])), &n); err != nil {
		return "", false
	}
	if typ != syscall.REG_SZ && typ != syscall.REG_EXPAND_SZ {
		return "", false
	}
	return syscall.UTF16ToString(buf[:n/2]), true
}

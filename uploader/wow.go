package main

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	flavourDir     = "_forever_"
	wowExeName     = "Wow.exe"
	savedVarsName  = "NeverwhereRoster.lua"
	defaultWowRoot = `C:\Program Files (x86)\World of Warcraft`
)

// SavedFile is one NeverwhereRoster.lua found in the WoW folder.
type SavedFile struct {
	Path    string
	Account string // name of the WTF\Account\<ACCOUNT> folder
}

// findSavedFiles lists every
// <wowDir>\WTF\Account\<ACCOUNT>\SavedVariables\NeverwhereRoster.lua.
func findSavedFiles(wowDir string) []SavedFile {
	accounts := filepath.Join(wowDir, "WTF", "Account")
	entries, err := os.ReadDir(accounts)
	if err != nil {
		return nil
	}
	var files []SavedFile
	for _, e := range entries {
		p := filepath.Join(accounts, e.Name(), "SavedVariables", savedVarsName)
		if fi, err := os.Stat(p); err == nil && fi.Mode().IsRegular() {
			files = append(files, SavedFile{Path: p, Account: e.Name()})
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

// isForeverPath reports whether a process image path lies inside a
// "_forever_" flavour folder. Other flavours (_retail_, _classic_, ...) ship
// a Wow.exe too and must be ignored.
func isForeverPath(image string) bool {
	p := strings.ToLower(strings.ReplaceAll(image, "/", `\`))
	return strings.Contains(p, `\`+flavourDir+`\`)
}

// foreverDirFrom turns anything pointing into a WoW installation into the
// path of its _forever_ folder. It accepts the WoW root, any flavour folder
// (with or without a trailing separator) or the path of a Wow.exe:
//
//	C:\Games\World of Warcraft             -> C:\Games\World of Warcraft\_forever_
//	C:\Games\World of Warcraft\_retail_\   -> C:\Games\World of Warcraft\_forever_
//	C:\Games\WoW\_forever_\Wow.exe         -> C:\Games\WoW\_forever_
func foreverDirFrom(p string) string {
	sep := `\`
	if !strings.Contains(p, `\`) {
		sep = "/"
	}
	p = strings.TrimRight(strings.TrimSpace(p), `\/`)
	if p == "" {
		return ""
	}
	dir, base := splitLast(p)
	if strings.EqualFold(base, wowExeName) {
		p = dir
		dir, base = splitLast(p)
	}
	switch {
	case strings.EqualFold(base, flavourDir):
		return p
	case len(base) > 2 && strings.HasPrefix(base, "_") && strings.HasSuffix(base, "_"):
		return dir + sep + flavourDir // sibling flavour folder
	default:
		return p + sep + flavourDir
	}
}

// splitLast splits a path at its last separator (either kind).
func splitLast(p string) (dir, base string) {
	i := strings.LastIndexAny(p, `\/`)
	if i < 0 {
		return "", p
	}
	return p[:i], p[i+1:]
}

func dirExists(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.IsDir()
}

// WowLocation is the result of looking for the _forever_ folder.
type WowLocation struct {
	Dir    string // the _forever_ folder ("" if there is no candidate at all)
	Source string // which discovery step produced it
	Exists bool   // whether Dir exists on disk
}

// locateWow finds the WoW "_forever_" folder. Order: config override, a
// running Wow.exe (remembered in the config), the Blizzard registry key, the
// default install location.
func locateWow(store *Store, log *Logger) WowLocation {
	if p := strings.TrimSpace(store.Get().WowPath); p != "" {
		p = strings.TrimRight(p, `\/`)
		// Be lenient when the override names the WoW root.
		if sub := filepath.Join(p, flavourDir); dirExists(sub) {
			p = sub
		}
		return WowLocation{Dir: p, Source: "config (wowPath)", Exists: dirExists(p)}
	}

	if dir := runningForeverDir(); dir != "" {
		if err := store.Update(func(c *Config) { c.WowPath = dir }); err != nil {
			log.Printf("could not remember WoW path: %v", err)
		} else {
			log.Printf("found running WoW, remembering path %s", dir)
		}
		return WowLocation{Dir: dir, Source: "running Wow.exe", Exists: dirExists(dir)}
	}

	if install := registryInstallPath(); install != "" {
		if dir := foreverDirFrom(install); dirExists(dir) {
			return WowLocation{Dir: dir, Source: "registry (InstallPath)", Exists: true}
		}
	}

	dir := defaultWowRoot + `\` + flavourDir
	return WowLocation{Dir: dir, Source: "default location", Exists: dirExists(dir)}
}

// runningForeverDir returns the _forever_ folder of a running Wow.exe, or "".
func runningForeverDir() string {
	paths, _ := wowProcessPaths()
	for _, p := range paths {
		if isForeverPath(p) {
			return foreverDirFrom(p)
		}
	}
	return ""
}

// wowRunning reports whether a "Forever" WoW client is running. A Wow.exe
// whose image path cannot be read is counted, to be on the safe side.
func wowRunning() bool {
	paths, unreadable := wowProcessPaths()
	if unreadable > 0 {
		return true
	}
	for _, p := range paths {
		if isForeverPath(p) {
			return true
		}
	}
	return false
}

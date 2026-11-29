//go:build windows

package main

import (
	"context"
	"fmt"
	"runtime"
	"sync"
	"syscall"
	"unsafe"
)

var (
	procGetModuleHandleW = kernel32.NewProc("GetModuleHandleW")

	procRegisterClassExW         = user32.NewProc("RegisterClassExW")
	procCreateWindowExW          = user32.NewProc("CreateWindowExW")
	procDefWindowProcW           = user32.NewProc("DefWindowProcW")
	procDestroyWindow            = user32.NewProc("DestroyWindow")
	procGetMessageW              = user32.NewProc("GetMessageW")
	procTranslateMessage         = user32.NewProc("TranslateMessage")
	procDispatchMessageW         = user32.NewProc("DispatchMessageW")
	procPostMessageW             = user32.NewProc("PostMessageW")
	procPostQuitMessage          = user32.NewProc("PostQuitMessage")
	procRegisterWindowMessageW   = user32.NewProc("RegisterWindowMessageW")
	procCreatePopupMenu          = user32.NewProc("CreatePopupMenu")
	procAppendMenuW              = user32.NewProc("AppendMenuW")
	procTrackPopupMenu           = user32.NewProc("TrackPopupMenu")
	procDestroyMenu              = user32.NewProc("DestroyMenu")
	procSetForegroundWindow      = user32.NewProc("SetForegroundWindow")
	procGetCursorPos             = user32.NewProc("GetCursorPos")
	procGetSystemMetrics         = user32.NewProc("GetSystemMetrics")
	procLoadIconW                = user32.NewProc("LoadIconW")
	procCreateIconFromResourceEx = user32.NewProc("CreateIconFromResourceEx")
	procDestroyIcon              = user32.NewProc("DestroyIcon")

	procShellNotifyIconW = shell32.NewProc("Shell_NotifyIconW")
)

const (
	wmNull        = 0x0000
	wmDestroy     = 0x0002
	wmEndSession  = 0x0016
	wmContextMenu = 0x007B
	wmLButtonUp   = 0x0202
	wmRButtonUp   = 0x0205
	wmApp         = 0x8000

	msgTray    = wmApp + 1 // notifications from the tray icon
	msgRefresh = wmApp + 2 // posted by other goroutines: update tip, show balloons

	nimAdd    = 0
	nimModify = 1
	nimDelete = 2

	nifMessage = 0x01
	nifIcon    = 0x02
	nifTip     = 0x04
	nifInfo    = 0x10

	niifInfo    = 1
	niifWarning = 2
	niifError   = 3

	mfString    = 0x0000
	mfGrayed    = 0x0001
	mfChecked   = 0x0008
	mfSeparator = 0x0800

	tpmRightButton = 0x0002
	tpmNoNotify    = 0x0080
	tpmReturnCmd   = 0x0100

	smCxSmIcon      = 49
	idiApplication  = 32512
	iconVersion     = 0x00030000
	trayIconID      = 1
	trayWindowClass = appName + ".TrayWindow"
)

// Menu command identifiers.
const (
	cmdUpload = iota + 1
	cmdLink
	cmdWebsite
	cmdAutostart
	cmdOpenLog
	cmdQuit
)

type wndClassEx struct {
	size       uint32
	style      uint32
	wndProc    uintptr
	clsExtra   int32
	wndExtra   int32
	instance   uintptr
	icon       uintptr
	cursor     uintptr
	background uintptr
	menuName   *uint16
	className  *uint16
	iconSm     uintptr
}

type point struct{ x, y int32 }

type winMsg struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      point
}

// notifyIconData is NOTIFYICONDATAW.
type notifyIconData struct {
	size            uint32
	hwnd            uintptr
	id              uint32
	flags           uint32
	callbackMessage uint32
	icon            uintptr
	tip             [128]uint16
	state           uint32
	stateMask       uint32
	info            [256]uint16
	version         uint32 // union with uTimeout
	infoTitle       [64]uint16
	infoFlags       uint32
	guidItem        [16]byte
	balloonIcon     uintptr
}

type balloon struct {
	level       Level
	title, text string
}

// tray owns the hidden window, the notification icon and its menu. All Win32
// UI calls happen on the goroutine that runs the message loop; other
// goroutines only queue work and post msgRefresh.
type tray struct {
	app    *App
	ctx    context.Context // cancelled on quit; stops the background work
	cancel context.CancelFunc
	hwnd   uintptr
	icon   uintptr

	taskbarCreated uint32 // broadcast when Explorer (re)creates the taskbar

	mu      sync.Mutex
	pending []balloon
}

// theTray is what the window procedure works on (there is only one window).
var theTray *tray

// runTray runs the tray application until "Quit" and returns the exit code.
func runTray(app *App) int {
	if !acquireSingleInstance() {
		app.log.Printf("another instance is already running; exiting")
		return 0
	}
	// Windows delivers window messages to the thread that created the window.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	t := &tray{app: app, ctx: ctx, cancel: cancel}
	theTray = t
	if err := t.create(); err != nil {
		app.log.Printf("cannot create tray icon: %v", err)
		return 1
	}
	app.notify = t.notify
	app.changed = t.requestRefresh
	app.log.Printf("%s %s started (server %s)", appName, version, app.store.Server())
	go app.Run(ctx)

	var m winMsg
	for {
		r, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 { // 0: WM_QUIT, -1: error
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	app.log.Printf("exiting")
	return 0
}

// create registers the window class, creates the hidden window and adds the
// notification icon.
func (t *tray) create() error {
	instance, _, _ := procGetModuleHandleW.Call(0)
	className := utf16Ptr(trayWindowClass)
	wc := wndClassEx{
		wndProc:   syscall.NewCallback(trayWndProc),
		instance:  instance,
		className: className,
	}
	wc.size = uint32(unsafe.Sizeof(wc))
	if atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		return fmt.Errorf("RegisterClassEx: %v", err)
	}
	// A normal (never shown) top-level window rather than a message-only one,
	// so that it receives the TaskbarCreated broadcast.
	hwnd, _, err := procCreateWindowExW.Call(0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(utf16Ptr("Neverwhere Uploader"))),
		0, 0, 0, 0, 0, 0, 0, instance, 0)
	if hwnd == 0 {
		return fmt.Errorf("CreateWindowEx: %v", err)
	}
	t.hwnd = hwnd

	r, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(utf16Ptr("TaskbarCreated"))))
	t.taskbarCreated = uint32(r)

	t.icon = loadTrayIcon()
	if !t.addIcon() {
		// Explorer may not be up yet (autostart); TaskbarCreated will retry.
		t.app.log.Printf("tray icon not added yet; waiting for the taskbar")
	}
	return nil
}

// loadTrayIcon returns the embedded icon at small-icon size, or the stock
// application icon if that fails.
func loadTrayIcon() uintptr {
	if h, _ := embeddedIcon(); h != 0 {
		return h
	}
	h, _, _ := procLoadIconW.Call(0, idiApplication)
	return h
}

// embeddedIcon creates an HICON from the embedded .ico at the system's small
// icon size. It returns 0 on failure.
func embeddedIcon() (icon uintptr, size int) {
	cx, _, _ := procGetSystemMetrics.Call(smCxSmIcon)
	size = int(cx)
	if size <= 0 {
		size = 16
	}
	img, err := pickIconImage(iconICO, size)
	if err != nil || len(img) == 0 {
		return 0, size
	}
	icon, _, _ = procCreateIconFromResourceEx.Call(
		uintptr(unsafe.Pointer(&img[0])), uintptr(len(img)),
		1 /* fIcon */, iconVersion, uintptr(size), uintptr(size), 0 /* LR_DEFAULTCOLOR */)
	return icon, size
}

// iconSelfTest reports (for --status) whether the embedded icon is usable.
func iconSelfTest() string {
	h, size := embeddedIcon()
	if h == 0 {
		return "embedded icon FAILED to load (stock icon would be used)"
	}
	procDestroyIcon.Call(h)
	return fmt.Sprintf("embedded icon loads OK (%dx%d)", size, size)
}

// iconData returns a NOTIFYICONDATA identifying our icon.
func (t *tray) iconData() *notifyIconData {
	nid := &notifyIconData{hwnd: t.hwnd, id: trayIconID}
	nid.size = uint32(unsafe.Sizeof(*nid))
	return nid
}

func (t *tray) tipText() string { return "Neverwhere Uploader — " + t.app.StatusText() }

func (t *tray) addIcon() bool {
	nid := t.iconData()
	nid.flags = nifMessage | nifIcon | nifTip
	nid.callbackMessage = msgTray
	nid.icon = t.icon
	copyUTF16(nid.tip[:], t.tipText())
	ok, _, _ := procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(nid)))
	return ok != 0
}

func (t *tray) removeIcon() {
	procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(t.iconData())))
}

// notify queues a balloon; safe to call from any goroutine.
func (t *tray) notify(level Level, title, text string) {
	t.mu.Lock()
	t.pending = append(t.pending, balloon{level, title, text})
	t.mu.Unlock()
	t.requestRefresh()
}

// requestRefresh asks the UI thread to update the tooltip and show queued
// balloons; safe to call from any goroutine.
func (t *tray) requestRefresh() {
	procPostMessageW.Call(t.hwnd, msgRefresh, 0, 0)
}

// refresh runs on the UI thread.
func (t *tray) refresh() {
	t.mu.Lock()
	pending := t.pending
	t.pending = nil
	t.mu.Unlock()

	nid := t.iconData()
	nid.flags = nifTip
	copyUTF16(nid.tip[:], t.tipText())
	procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(nid)))

	for _, b := range pending {
		nid := t.iconData()
		nid.flags = nifInfo
		copyUTF16(nid.infoTitle[:], b.title)
		copyUTF16(nid.info[:], b.text)
		switch b.level {
		case LevelError:
			nid.infoFlags = niifError
		case LevelWarning:
			nid.infoFlags = niifWarning
		default:
			nid.infoFlags = niifInfo
		}
		procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(nid)))
	}
}

// showMenu builds and shows the popup menu and runs the chosen command.
func (t *tray) showMenu() {
	menu, _, _ := procCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer procDestroyMenu.Call(menu)

	add := func(flags uintptr, id uintptr, text string) {
		procAppendMenuW.Call(menu, flags, id, uintptr(unsafe.Pointer(utf16Ptr(text))))
	}
	linkText := "Link to Discord account…"
	if t.app.Linked() {
		linkText = "Re-link…"
	}
	autostart := uintptr(mfString)
	autostartOn := autostartEnabled()
	if autostartOn {
		autostart |= mfChecked
	}
	add(mfString|mfGrayed, 0, t.app.StatusText())
	add(mfSeparator, 0, "")
	add(mfString, cmdUpload, "Upload now")
	add(mfString, cmdLink, linkText)
	add(mfString, cmdWebsite, "Open roster website")
	add(mfSeparator, 0, "")
	add(autostart, cmdAutostart, "Start with Windows")
	add(mfString, cmdOpenLog, "Open log file")
	add(mfSeparator, 0, "")
	add(mfString, cmdQuit, "Quit")

	var pt point
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	// Required so that the menu closes when the user clicks elsewhere.
	procSetForegroundWindow.Call(t.hwnd)
	cmd, _, _ := procTrackPopupMenu.Call(menu, tpmRightButton|tpmNoNotify|tpmReturnCmd,
		uintptr(pt.x), uintptr(pt.y), 0, t.hwnd, 0)
	procPostMessageW.Call(t.hwnd, wmNull, 0, 0)

	switch cmd {
	case cmdUpload:
		t.app.log.Printf("menu: upload now")
		t.app.RequestSync(syncManual)
	case cmdLink:
		t.app.log.Printf("menu: link")
		go t.app.LinkInteractive(t.ctx)
	case cmdWebsite:
		t.open(t.app.store.Server())
	case cmdAutostart:
		if err := setAutostart(!autostartOn); err != nil {
			t.app.log.Printf("cannot change autostart: %v", err)
			t.notify(LevelError, "Neverwhere Uploader", "Could not change the autostart setting: "+err.Error())
		} else {
			t.app.log.Printf("start with Windows: %v", !autostartOn)
		}
	case cmdOpenLog:
		t.open(t.app.log.Path())
	case cmdQuit:
		procDestroyWindow.Call(t.hwnd)
	}
}

func (t *tray) open(target string) {
	if err := openInShell(target); err != nil {
		t.app.log.Printf("cannot open %s: %v", target, err)
		t.notify(LevelError, "Neverwhere Uploader", "Could not open "+target)
	}
}

// trayWndProc is the window procedure of the hidden window.
func trayWndProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	t := theTray
	switch {
	case t == nil:
	case uint32(msg) == msgTray:
		switch uint32(lParam) & 0xFFFF {
		case wmRButtonUp, wmLButtonUp, wmContextMenu:
			t.showMenu()
		}
		return 0
	case uint32(msg) == msgRefresh:
		t.refresh()
		return 0
	case t.taskbarCreated != 0 && uint32(msg) == t.taskbarCreated:
		t.addIcon() // Explorer restarted: our icon is gone, add it again
		return 0
	case uint32(msg) == wmEndSession:
		if wParam != 0 { // logging off / shutting down
			t.cancel()
			t.removeIcon()
		}
		return 0
	case uint32(msg) == wmDestroy:
		t.cancel()
		t.removeIcon()
		procPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := procDefWindowProcW.Call(hwnd, msg, wParam, lParam)
	return r
}

// copyUTF16 copies s into a fixed-size, NUL-terminated UTF-16 buffer,
// truncating if needed.
func copyUTF16(dst []uint16, s string) {
	src := syscall.StringToUTF16(sanitize(s))
	if len(src) > len(dst) {
		src = src[:len(dst)]
		src[len(src)-1] = 0
	}
	copy(dst, src)
}

// sanitize drops NUL characters, which StringToUTF16 cannot handle.
func sanitize(s string) string {
	out := make([]rune, 0, len(s))
	for _, r := range s {
		if r != 0 {
			out = append(out, r)
		}
	}
	return string(out)
}

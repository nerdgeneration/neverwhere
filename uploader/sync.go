package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

const (
	pollInterval   = 3 * time.Second  // process list polling
	checkInterval  = 60 * time.Second // periodic mtime check
	flushDelay     = 2 * time.Second  // wait after WoW exits / file was written
	retryBaseDelay = 5 * time.Second
	retryMaxDelay  = 5 * time.Minute
)

// Level is the severity of a user notification.
type Level int

const (
	LevelInfo Level = iota
	LevelWarning
	LevelError
)

// syncMode says why a sync runs, which decides how thorough it is.
type syncMode int

const (
	// syncPeriodic only looks at files whose mtime changed since the last look.
	syncPeriodic syncMode = iota
	// syncFull hashes every file (WoW just exited, retry, just linked).
	syncFull
	// syncManual is "Upload now": uploads every file even if unchanged and
	// always tells the user what happened.
	syncManual
)

// SyncResult summarises one sync pass.
type SyncResult struct {
	Uploaded  int // files accepted by the server
	Changed   int // sum of "changed" reported by the server
	Members   int // sum of "members" reported by the server
	Unchanged int // files skipped because their hash was already uploaded
	Fresh     int // files skipped because they were written < 2 s ago
	Failed    int // files that failed with a retryable error
	Rejected  int // files the server refused with 403
	Err       error
}

// Retry reports whether another pass should be scheduled soon.
func (r SyncResult) Retry() bool { return r.Failed > 0 || r.Fresh > 0 }

var (
	errNotLinked   = errors.New("not linked to a Discord account yet")
	errNoWowFolder = errors.New("World of Warcraft folder not found")
)

// App holds the platform-independent logic: deciding what to upload, the
// link flow and the background monitor. The UI plugs in through the hooks.
type App struct {
	store   *Store
	log     *Logger
	version string

	// Hooks; all have working defaults (see NewApp).
	notify  func(level Level, title, text string) // balloon / toast
	openURL func(target string) error             // open in default browser
	locate  func() WowLocation                    // find the _forever_ folder
	running func() bool                           // is a Forever client running?
	changed func()                                // status text may have changed

	// linkPollEvery overrides the server-provided poll interval (tests).
	linkPollEvery time.Duration

	requests chan syncMode // sync requests for the monitor goroutine
	syncMu   sync.Mutex    // serialises Sync

	mu       sync.Mutex
	seen     map[string]time.Time // mtime of each file when last fully handled
	rejected map[string]string    // path -> hash the server answered 403 for
	failures int                  // consecutive sync passes with retryable errors
	linking  bool
}

// NewApp wires up an App with the real platform hooks.
func NewApp(store *Store, log *Logger, version string) *App {
	a := &App{
		store:    store,
		log:      log,
		version:  version,
		notify:   func(Level, string, string) {},
		openURL:  openInShell,
		running:  wowRunning,
		changed:  func() {},
		requests: make(chan syncMode, 4),
		seen:     map[string]time.Time{},
		rejected: map[string]string{},
	}
	a.locate = func() WowLocation { return locateWow(store, log) }
	return a
}

func (a *App) client() *Client { return NewClient(a.store.Server(), a.version) }

// StatusText is the status line of the tray menu.
func (a *App) StatusText() string {
	cfg := a.store.Get()
	if cfg.Token == "" {
		a.mu.Lock()
		linking := a.linking
		a.mu.Unlock()
		if linking {
			return "Waiting for Discord link…"
		}
		return "Not linked"
	}
	s := "Linked"
	if cfg.User != "" {
		s += " as " + cfg.User
	}
	if t := cfg.LastUploadTime(); !t.IsZero() {
		t = t.Local()
		layout := "2 Jan 15:04"
		if now := time.Now(); t.YearDay() == now.YearDay() && t.Year() == now.Year() {
			layout = "15:04"
		}
		s += " — last upload " + t.Format(layout)
	}
	return s
}

// Linked reports whether an upload token is stored.
func (a *App) Linked() bool { return a.store.Get().Token != "" }

// RequestSync asks the monitor goroutine to run a sync pass.
func (a *App) RequestSync(mode syncMode) {
	select {
	case a.requests <- mode:
	default: // a request is already queued
	}
}

// Sync uploads every NeverwhereRoster.lua whose content differs from what the
// server already has. It never retries by itself; the caller schedules that.
func (a *App) Sync(ctx context.Context, mode syncMode) SyncResult {
	a.syncMu.Lock()
	defer a.syncMu.Unlock()

	var res SyncResult
	cfg := a.store.Get()
	if cfg.Token == "" {
		res.Err = errNotLinked
		return res
	}
	loc := a.locate()
	if !loc.Exists {
		res.Err = fmt.Errorf("%w (looked at %q)", errNoWowFolder, loc.Dir)
		return res
	}

	client := a.client()
	var lastErr error
	for _, f := range findSavedFiles(loc.Dir) {
		fi, err := os.Stat(f.Path)
		if err != nil {
			continue
		}
		mtime := fi.ModTime()
		if mode == syncPeriodic && a.seenAt(f.Path).Equal(mtime) {
			continue
		}
		if time.Since(mtime) < flushDelay {
			res.Fresh++ // possibly still being written; look again shortly
			continue
		}
		data, err := os.ReadFile(f.Path)
		if err != nil {
			a.log.Printf("cannot read %s: %v", f.Path, err)
			res.Failed++
			lastErr = err
			continue
		}
		sum := hashBytes(data)
		if mode != syncManual {
			if cfg.Uploaded[f.Path] == sum {
				a.markSeen(f.Path, mtime)
				res.Unchanged++
				continue
			}
			if a.rejectedHash(f.Path) == sum {
				a.markSeen(f.Path, mtime)
				res.Rejected++
				continue
			}
		}

		a.log.Printf("uploading %s (account %s, %d bytes)", f.Path, f.Account, len(data))
		out, err := client.Upload(ctx, cfg.Token, f.Account, data)
		switch {
		case err == nil:
			a.log.Printf("upload ok: guilds=%d members=%d changed=%d", out.Guilds, out.Members, out.Changed)
			path, now := f.Path, time.Now().Format(time.RFC3339)
			if serr := a.store.Update(func(c *Config) {
				c.Uploaded[path] = sum
				c.LastUpload = now
			}); serr != nil {
				a.log.Printf("cannot save config: %v", serr)
			}
			a.markSeen(f.Path, mtime)
			a.setRejected(f.Path, "")
			res.Uploaded++
			res.Changed += out.Changed
			res.Members += out.Members

		case errors.Is(err, ErrUnauthorized):
			a.log.Printf("upload failed: %v; clearing token", err)
			if serr := a.store.Update(func(c *Config) { c.Token, c.User = "", "" }); serr != nil {
				a.log.Printf("cannot save config: %v", serr)
			}
			res.Err = ErrUnauthorized
			a.notify(LevelWarning, "Neverwhere Uploader needs re-linking",
				"The server no longer accepts this PC's link. Right-click the tray icon and choose \"Link to Discord account…\".")
			a.finish(mode, &res, nil)
			return res

		case errors.Is(err, ErrForbidden):
			a.log.Printf("upload refused: %v", err)
			a.markSeen(f.Path, mtime)
			a.setRejected(f.Path, sum) // don't try again until the file changes
			res.Rejected++
			who := cfg.User
			if who == "" {
				who = "Your Discord account"
			}
			a.notify(LevelWarning, "Roster upload refused",
				who+" is no longer authorised to upload the guild roster.")

		default:
			a.log.Printf("upload failed (will retry): %v", err)
			res.Failed++
			lastErr = err
		}
	}
	a.finish(mode, &res, lastErr)
	return res
}

// finish updates the failure streak and shows the balloons for a sync pass.
func (a *App) finish(mode syncMode, res *SyncResult, lastErr error) {
	a.mu.Lock()
	firstFailure := res.Failed > 0 && a.failures == 0
	if res.Failed > 0 {
		a.failures++
	} else if res.Err == nil {
		a.failures = 0
	}
	a.mu.Unlock()
	defer a.changed()

	manual := mode == syncManual
	switch {
	case res.Err != nil:
		// Already reported by the caller.
	case res.Failed > 0:
		// Only the first failure of a streak gets a balloon; retries are silent.
		if firstFailure || manual {
			a.notify(LevelError, "Roster upload failed", fmt.Sprintf("%v\nWill retry automatically.", lastErr))
		}
	case res.Uploaded > 0 && res.Changed > 0:
		a.notify(LevelInfo, "Guild roster uploaded",
			fmt.Sprintf("%d members, %s.", res.Members, plural(res.Changed, "change")))
	case res.Uploaded > 0 && manual:
		a.notify(LevelInfo, "Guild roster uploaded", "Nothing changed since the last upload.")
	case manual && res.Fresh > 0:
		a.notify(LevelInfo, "Neverwhere Uploader", "The roster file was just written; uploading in a moment.")
	case manual && res.Rejected == 0:
		a.notify(LevelInfo, "Neverwhere Uploader",
			"No NeverwhereRoster.lua found yet. Log in with the addon enabled, then exit WoW or /reload.")
	}
}

func plural(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}

func (a *App) seenAt(path string) time.Time {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.seen[path]
}

func (a *App) markSeen(path string, mtime time.Time) {
	a.mu.Lock()
	a.seen[path] = mtime
	a.mu.Unlock()
}

func (a *App) rejectedHash(path string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.rejected[path]
}

func (a *App) setRejected(path, sum string) {
	a.mu.Lock()
	if sum == "" {
		delete(a.rejected, path)
	} else {
		a.rejected[path] = sum
	}
	a.mu.Unlock()
}

// retryDelay is the backoff before retry number n (1-based): 5 s, 15 s, 45 s,
// ... capped at 5 minutes.
func retryDelay(n int) time.Duration {
	d := retryBaseDelay
	for i := 1; i < n; i++ {
		d *= 3
		if d >= retryMaxDelay {
			return retryMaxDelay
		}
	}
	return d
}

// Run is the background monitor. It watches for WoW exiting, performs the
// periodic checks and retries, and serves RequestSync. It returns when ctx is
// cancelled.
func (a *App) Run(ctx context.Context) {
	if !a.Linked() {
		go a.LinkInteractive(ctx) // first run
	}

	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()

	var (
		wasRunning = a.running()
		nextCheck  = time.Now() // check right away on start
		retryAt    time.Time    // zero: no retry pending
	)
	a.log.Printf("monitor started (WoW running: %v)", wasRunning)

	run := func(mode syncMode) {
		res := a.Sync(ctx, mode)
		switch {
		case errors.Is(res.Err, errNotLinked):
			if mode == syncManual {
				go a.LinkInteractive(ctx)
			}
		case errors.Is(res.Err, errNoWowFolder):
			if mode == syncManual {
				a.notify(LevelError, "Neverwhere Uploader", res.Err.Error()+
					". Start WoW once while the uploader is running, or set wowPath in config.json.")
			}
		}
		a.mu.Lock()
		failures := a.failures
		a.mu.Unlock()
		switch {
		case res.Failed > 0:
			retryAt = time.Now().Add(retryDelay(failures))
			a.log.Printf("retrying in %s", retryDelay(failures))
		case res.Fresh > 0:
			retryAt = time.Now().Add(flushDelay + time.Second)
		default:
			retryAt = time.Time{}
		}
		nextCheck = time.Now().Add(checkInterval)
	}

	for {
		select {
		case <-ctx.Done():
			return

		case mode := <-a.requests:
			run(mode)

		case <-ticker.C:
			isRunning := a.running()
			exited := wasRunning && !isRunning
			if isRunning != wasRunning {
				a.log.Printf("WoW running: %v", isRunning)
			}
			wasRunning = isRunning

			now := time.Now()
			switch {
			case exited:
				// Give WoW a moment to finish flushing SavedVariables.
				select {
				case <-ctx.Done():
					return
				case <-time.After(flushDelay):
				}
				run(syncFull)
			case !retryAt.IsZero():
				// While a retry is pending the periodic check stays out of
				// the way so that the backoff is respected.
				if now.After(retryAt) {
					run(syncFull)
				}
			case now.After(nextCheck):
				run(syncPeriodic)
			}
		}
	}
}

// Link runs the device-link flow to completion: it asks the server for a
// code, calls announce (which shows/opens the verify URL) and polls until the
// link is approved, expires or ctx is cancelled. On success the token and
// user name are stored.
func (a *App) Link(ctx context.Context, announce func(*LinkStart)) (user string, err error) {
	client := a.client()
	device, _ := os.Hostname()
	if device == "" {
		device = "unknown"
	}
	start, err := client.LinkStart(ctx, device)
	if err != nil {
		return "", err
	}
	a.log.Printf("link started: code %s, verify at %s", start.Code, start.VerifyURL)
	announce(start)

	interval := time.Duration(start.Interval) * time.Second
	if interval <= 0 {
		interval = 3 * time.Second
	}
	if a.linkPollEvery > 0 {
		interval = a.linkPollEvery
	}
	expires := time.Duration(start.ExpiresIn) * time.Second
	if expires <= 0 {
		expires = 10 * time.Minute
	}
	deadline := time.Now().Add(expires)

	for {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(interval):
		}
		if time.Now().After(deadline) {
			return "", ErrLinkExpired
		}
		poll, err := client.LinkPoll(ctx, start.Secret)
		switch {
		case err == nil:
		case isPermanent(err):
			return "", err
		default:
			a.log.Printf("link poll failed (will keep trying): %v", err)
			continue
		}
		if poll.Status == "approved" && poll.Token != "" {
			if err := a.store.Update(func(c *Config) { c.Token, c.User = poll.Token, poll.User }); err != nil {
				return "", fmt.Errorf("cannot save config: %v", err)
			}
			a.log.Printf("linked as %q", poll.User)
			return poll.User, nil
		}
	}
}

// LinkInteractive is the tray flavour of Link: it opens the browser, reports
// the outcome with balloons and triggers an upload once linked. Only one
// link flow runs at a time.
func (a *App) LinkInteractive(ctx context.Context) {
	a.mu.Lock()
	if a.linking {
		a.mu.Unlock()
		return
	}
	a.linking = true
	a.mu.Unlock()
	a.changed()
	defer func() {
		a.mu.Lock()
		a.linking = false
		a.mu.Unlock()
		a.changed()
	}()

	user, err := a.Link(ctx, func(s *LinkStart) {
		if err := a.openURL(s.VerifyURL); err != nil {
			a.log.Printf("cannot open browser: %v", err)
			a.notify(LevelWarning, "Link Neverwhere Uploader", "Open this page to link: "+s.VerifyURL)
			return
		}
		a.notify(LevelInfo, "Link Neverwhere Uploader",
			"Confirm the code "+s.Code+" in the browser window that just opened.")
	})
	switch {
	case err == nil:
		if user == "" {
			user = "your Discord account"
		}
		a.notify(LevelInfo, "Neverwhere Uploader linked", "Linked as "+user+".")
		a.RequestSync(syncFull)
	case errors.Is(err, ErrLinkExpired):
		a.log.Printf("link expired")
		a.notify(LevelWarning, "Link expired",
			"The link code was not confirmed in time. Right-click the tray icon to try again.")
	case errors.Is(err, context.Canceled):
	default:
		a.log.Printf("link failed: %v", err)
		a.notify(LevelError, "Linking failed", err.Error())
	}
}

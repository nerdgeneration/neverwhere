// NeverwhereUploader is a small Windows tray application that uploads the
// NeverwhereRoster addon's SavedVariables to the guild website whenever World
// of Warcraft exits (or the file otherwise changes).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"time"
)

// version is reported to the server as "X-NW-Client: uploader/<version>".
// Override at build time with -ldflags "-X main.version=1.2.3".
var version = "1.0.1"

func main() { os.Exit(run(os.Args[1:])) }

func run(args []string) int {
	fs := flag.NewFlagSet(appName, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var (
		once    = fs.Bool("once", false, "upload changed files once and exit")
		status  = fs.Bool("status", false, "print configuration and discovered paths, then exit")
		link    = fs.Bool("link", false, "link this PC to a Discord account in the foreground, then exit")
		showVer = fs.Bool("version", false, "print the version and exit")
	)
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		out := cliOutput()
		if err == nil {
			err = fmt.Errorf("unexpected argument %q", fs.Arg(0))
		}
		if !errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(out, err)
		}
		fmt.Fprintf(out, "Usage: %s [--once | --status | --link | --version]\n", appName)
		fs.SetOutput(out)
		fs.PrintDefaults()
		fmt.Fprintln(out, "Without flags the uploader runs in the system tray.")
		return 2
	}
	cli := *once || *status || *link || *showVer

	var out io.Writer = io.Discard
	if cli {
		out = cliOutput()
	}
	if *showVer {
		fmt.Fprintf(out, "%s %s\n", appName, version)
		return 0
	}

	dir, err := appDir()
	if err != nil {
		fmt.Fprintln(out, "cannot determine the config folder:", err)
		return 1
	}
	log := NewLogger(filepath.Join(dir, "uploader.log"))
	store, warning, err := OpenStore(filepath.Join(dir, "config.json"))
	if err != nil {
		log.Printf("cannot load config: %v", err)
		fmt.Fprintln(out, "cannot load config:", err)
		return 1
	}
	if warning != "" {
		log.Printf("%s", warning)
	}
	app := NewApp(store, log, version)

	switch {
	case *status:
		printStatus(out, app)
		return 0
	case *link, *once:
		log.SetEcho(out)
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
		defer cancel()
		if *link {
			if code := runLink(ctx, out, app); code != 0 || !*once {
				return code
			}
		}
		return runOnce(ctx, app)
	}
	return runTray(app)
}

// runOnce implements --once: discover, upload what changed, exit 0 or 1.
func runOnce(ctx context.Context, app *App) int {
	app.log.Printf("%s %s --once (server %s)", appName, version, app.store.Server())
	res := app.Sync(ctx, syncFull)
	if res.Fresh > 0 { // written a moment ago: wait for the flush and look again
		time.Sleep(flushDelay + time.Second)
		again := app.Sync(ctx, syncFull)
		again.Uploaded += res.Uploaded
		again.Unchanged += res.Unchanged
		res = again
	}
	switch {
	case res.Err != nil:
		app.log.Printf("error: %v", res.Err)
		return 1
	case res.Failed > 0 || res.Rejected > 0 || res.Fresh > 0:
		app.log.Printf("done with errors: %d uploaded, %d unchanged, %d failed, %d refused",
			res.Uploaded, res.Unchanged, res.Failed+res.Fresh, res.Rejected)
		return 1
	case res.Uploaded+res.Unchanged == 0:
		app.log.Printf("no %s found under %s", savedVarsName, app.locate().Dir)
	default:
		app.log.Printf("done: %d uploaded, %d unchanged", res.Uploaded, res.Unchanged)
	}
	return 0
}

// runLink implements --link: the device flow in the foreground.
func runLink(ctx context.Context, out io.Writer, app *App) int {
	app.log.Printf("%s %s --link (server %s)", appName, version, app.store.Server())
	user, err := app.Link(ctx, func(s *LinkStart) {
		fmt.Fprintf(out, "\nOpen this page to link this PC to your Discord account:\n\n    %s\n\nCode: %s\n\n", s.VerifyURL, s.Code)
		if err := app.openURL(s.VerifyURL); err != nil {
			app.log.Printf("could not open the browser automatically: %v", err)
		}
		fmt.Fprintln(out, "Waiting for confirmation…")
	})
	if err != nil {
		app.log.Printf("linking failed: %v", err)
		return 1
	}
	fmt.Fprintf(out, "Linked as %s.\n", user)
	// As in the tray: upload straight away. Not having anything to upload
	// yet is not a failure of --link.
	res := app.Sync(ctx, syncFull)
	if res.Err != nil {
		app.log.Printf("nothing uploaded: %v", res.Err)
	} else {
		app.log.Printf("%d uploaded, %d unchanged, %d failed", res.Uploaded, res.Unchanged, res.Failed+res.Fresh)
	}
	return 0
}

// printStatus implements --status.
func printStatus(out io.Writer, app *App) {
	cfg := app.store.Get()
	fmt.Fprintf(out, "%s %s\n", appName, version)
	fmt.Fprintf(out, "Config file:   %s\n", app.store.Path())
	fmt.Fprintf(out, "Log file:      %s\n", app.log.Path())
	server := app.store.Server()
	if os.Getenv(serverEnvVar) != "" {
		server += "  (from " + serverEnvVar + ")"
	}
	fmt.Fprintf(out, "Server:        %s\n", server)
	fmt.Fprintf(out, "Status:        %s\n", app.StatusText())
	fmt.Fprintf(out, "Autostart:     %s\n", yesNo(autostartEnabled()))
	fmt.Fprintf(out, "Tray icon:     %s\n", iconSelfTest())

	loc := app.locate()
	exists := "found"
	if !loc.Exists {
		exists = "NOT FOUND"
	}
	fmt.Fprintf(out, "WoW folder:    %s  [%s, via %s]\n", loc.Dir, exists, loc.Source)
	fmt.Fprintf(out, "WoW running:   %s\n", yesNo(app.running()))
	if !loc.Exists {
		return
	}
	files := findSavedFiles(loc.Dir)
	fmt.Fprintf(out, "Roster files:  %d\n", len(files))
	for _, f := range files {
		state := "unreadable"
		mtime := ""
		if fi, err := os.Stat(f.Path); err == nil {
			mtime = fi.ModTime().Format("2006-01-02 15:04:05")
		}
		if data, err := os.ReadFile(f.Path); err == nil {
			state = "changed, not uploaded yet"
			if cfg.Uploaded[f.Path] == hashBytes(data) {
				state = "uploaded"
			}
		}
		fmt.Fprintf(out, "  [%s] %s  (modified %s; %s)\n", f.Account, f.Path, mtime, state)
	}
}

func yesNo(b bool) string {
	if b {
		return "yes"
	}
	return "no"
}

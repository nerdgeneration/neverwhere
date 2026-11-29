package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeServer records uploads and answers with a configurable status.
type fakeServer struct {
	*httptest.Server
	mu      sync.Mutex
	status  int // status for /api/upload
	uploads []*http.Request
	bodies  []string
}

func newFakeServer(t *testing.T) *fakeServer {
	t.Helper()
	fs := &fakeServer{status: http.StatusOK}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/upload", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		fs.mu.Lock()
		fs.uploads = append(fs.uploads, r)
		fs.bodies = append(fs.bodies, string(body))
		status := fs.status
		fs.mu.Unlock()
		if status != http.StatusOK {
			http.Error(w, "nope", status)
			return
		}
		io.WriteString(w, `{"ok":true,"guilds":1,"members":123,"changed":5}`)
	})
	fs.Server = httptest.NewServer(mux)
	t.Cleanup(fs.Close)
	return fs
}

func (fs *fakeServer) setStatus(s int) {
	fs.mu.Lock()
	fs.status = s
	fs.mu.Unlock()
}

func (fs *fakeServer) count() int {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	return len(fs.uploads)
}

type note struct {
	level       Level
	title, text string
}

// testApp is an App wired to a temp config, a fake WoW folder and a server.
type testApp struct {
	*App
	wowDir string
	notes  []note
}

func newTestApp(t *testing.T, server string) *testApp {
	t.Helper()
	t.Setenv(serverEnvVar, "")
	dir := t.TempDir()
	store, _, err := OpenStore(filepath.Join(dir, "cfg", "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *Config) { c.Server, c.Token, c.User = server, "nwu_test", "Mark" }); err != nil {
		t.Fatal(err)
	}
	ta := &testApp{App: NewApp(store, NewLogger(""), "9.9.9"), wowDir: filepath.Join(dir, "_forever_")}
	ta.locate = func() WowLocation { return WowLocation{Dir: ta.wowDir, Source: "test", Exists: true} }
	ta.running = func() bool { return false }
	ta.openURL = func(string) error { return nil }
	ta.notify = func(l Level, title, text string) { ta.notes = append(ta.notes, note{l, title, text}) }
	return ta
}

// writeRoster writes an account's NeverwhereRoster.lua, backdated so that it
// does not count as "just written".
func (ta *testApp) writeRoster(t *testing.T, account, content string) string {
	t.Helper()
	p := filepath.Join(ta.wowDir, "WTF", "Account", account, "SavedVariables", savedVarsName)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Minute)
	if err := os.Chtimes(p, old, old); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestUploadSuccess(t *testing.T) {
	fs := newFakeServer(t)
	ta := newTestApp(t, fs.URL)
	p1 := ta.writeRoster(t, "ACCOUNT1", "NeverwhereRosterDB = { 1 }")
	p2 := ta.writeRoster(t, "ACCOUNT2", "NeverwhereRosterDB = { 2 }")

	res := ta.Sync(context.Background(), syncFull)
	if res.Err != nil || res.Uploaded != 2 || res.Failed != 0 || res.Changed != 10 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if fs.count() != 2 {
		t.Fatalf("server saw %d uploads, want 2", fs.count())
	}
	r := fs.uploads[0]
	for header, want := range map[string]string{
		"Authorization": "Bearer nwu_test",
		"Content-Type":  "text/plain; charset=utf-8",
		"X-NW-Account":  "ACCOUNT1",
		"X-NW-Client":   "uploader/9.9.9",
	} {
		if got := r.Header.Get(header); got != want {
			t.Errorf("%s = %q, want %q", header, got, want)
		}
	}
	if r.Method != http.MethodPost || fs.bodies[0] != "NeverwhereRosterDB = { 1 }" {
		t.Errorf("unexpected request: %s body %q", r.Method, fs.bodies[0])
	}

	cfg := ta.store.Get()
	if cfg.Uploaded[p1] != hashBytes([]byte("NeverwhereRosterDB = { 1 }")) || cfg.Uploaded[p2] == "" {
		t.Errorf("hashes not recorded: %v", cfg.Uploaded)
	}
	if cfg.LastUploadTime().IsZero() {
		t.Error("lastUpload not recorded")
	}
	if len(ta.notes) != 1 || ta.notes[0].level != LevelInfo {
		t.Errorf("want one info balloon, got %+v", ta.notes)
	}

	// The state must survive a restart.
	reopened, _, err := OpenStore(ta.store.Path())
	if err != nil || reopened.Get().Uploaded[p1] != cfg.Uploaded[p1] {
		t.Errorf("config not persisted: %v %v", err, reopened.Get())
	}
}

func TestUnchangedFileIsSkipped(t *testing.T) {
	fs := newFakeServer(t)
	ta := newTestApp(t, fs.URL)
	ta.writeRoster(t, "ACC", "v1")

	ta.Sync(context.Background(), syncFull)
	for _, mode := range []syncMode{syncFull, syncPeriodic} {
		res := ta.Sync(context.Background(), mode)
		if res.Uploaded != 0 || res.Failed != 0 {
			t.Fatalf("mode %d: unexpected result %+v", mode, res)
		}
	}
	if fs.count() != 1 {
		t.Fatalf("server saw %d uploads, want 1", fs.count())
	}
	if len(ta.notes) != 1 {
		t.Errorf("unchanged syncs must not notify: %+v", ta.notes)
	}

	// Same content rewritten (new mtime, e.g. /reload): still no upload.
	ta.writeRoster(t, "ACC", "v1")
	ta.Sync(context.Background(), syncPeriodic)
	if fs.count() != 1 {
		t.Fatalf("identical content was uploaded again")
	}

	// New content is picked up by the periodic mtime check.
	ta.writeRoster(t, "ACC", "v2")
	if res := ta.Sync(context.Background(), syncPeriodic); res.Uploaded != 1 {
		t.Fatalf("changed file not uploaded: %+v", res)
	}

	// "Upload now" uploads even when nothing changed.
	if res := ta.Sync(context.Background(), syncManual); res.Uploaded != 1 || fs.count() != 3 {
		t.Fatalf("manual sync: %+v, %d uploads", res, fs.count())
	}
}

func TestUnauthorizedClearsToken(t *testing.T) {
	fs := newFakeServer(t)
	fs.setStatus(http.StatusUnauthorized)
	ta := newTestApp(t, fs.URL)
	p := ta.writeRoster(t, "ACC", "v1")
	ta.writeRoster(t, "ACC2", "v1")

	res := ta.Sync(context.Background(), syncFull)
	if res.Err != ErrUnauthorized {
		t.Fatalf("want ErrUnauthorized, got %+v", res)
	}
	cfg := ta.store.Get()
	if cfg.Token != "" || cfg.User != "" {
		t.Errorf("token not cleared: %+v", cfg)
	}
	if cfg.Uploaded[p] != "" {
		t.Error("hash recorded despite 401")
	}
	if fs.count() != 1 {
		t.Errorf("kept uploading after 401: %d requests", fs.count())
	}
	if len(ta.notes) != 1 || ta.notes[0].level != LevelWarning {
		t.Errorf("want one re-link balloon, got %+v", ta.notes)
	}
	if res := ta.Sync(context.Background(), syncFull); res.Err != errNotLinked {
		t.Errorf("want errNotLinked afterwards, got %+v", res)
	}
	if ta.StatusText() != "Not linked" {
		t.Errorf("status = %q", ta.StatusText())
	}
}

func TestForbiddenIsNotRetriedUntilChange(t *testing.T) {
	fs := newFakeServer(t)
	fs.setStatus(http.StatusForbidden)
	ta := newTestApp(t, fs.URL)
	ta.writeRoster(t, "ACC", "v1")

	res := ta.Sync(context.Background(), syncFull)
	if res.Rejected != 1 || res.Retry() {
		t.Fatalf("unexpected result: %+v", res)
	}
	if ta.store.Get().Token == "" {
		t.Error("token must be kept on 403")
	}
	ta.Sync(context.Background(), syncFull)
	ta.Sync(context.Background(), syncPeriodic)
	if fs.count() != 1 || len(ta.notes) != 1 {
		t.Fatalf("403 was retried or re-notified: %d requests, %d balloons", fs.count(), len(ta.notes))
	}
	ta.writeRoster(t, "ACC", "v2")
	ta.Sync(context.Background(), syncPeriodic)
	if fs.count() != 2 {
		t.Fatalf("changed file not retried after 403")
	}
}

func TestServerErrorKeepsHashAndRetries(t *testing.T) {
	fs := newFakeServer(t)
	fs.setStatus(http.StatusBadGateway)
	ta := newTestApp(t, fs.URL)
	p := ta.writeRoster(t, "ACC", "v1")

	res := ta.Sync(context.Background(), syncFull)
	if res.Failed != 1 || !res.Retry() {
		t.Fatalf("unexpected result: %+v", res)
	}
	if ta.store.Get().Uploaded[p] != "" {
		t.Error("hash recorded despite failure")
	}
	ta.Sync(context.Background(), syncPeriodic) // still failing
	if len(ta.notes) != 1 || ta.notes[0].level != LevelError {
		t.Errorf("want exactly one error balloon for the streak, got %+v", ta.notes)
	}

	fs.setStatus(http.StatusOK)
	res = ta.Sync(context.Background(), syncFull)
	if res.Uploaded != 1 || res.Retry() {
		t.Fatalf("retry did not succeed: %+v", res)
	}
	if ta.store.Get().Uploaded[p] == "" {
		t.Error("hash not recorded after successful retry")
	}
}

func TestNetworkErrorIsRetryable(t *testing.T) {
	fs := newFakeServer(t)
	ta := newTestApp(t, fs.URL)
	fs.Close() // connection refused from now on
	ta.writeRoster(t, "ACC", "v1")
	if res := ta.Sync(context.Background(), syncFull); res.Failed != 1 || !res.Retry() {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestFreshlyWrittenFileIsSkipped(t *testing.T) {
	fs := newFakeServer(t)
	ta := newTestApp(t, fs.URL)
	p := ta.writeRoster(t, "ACC", "v1")
	now := time.Now()
	os.Chtimes(p, now, now)

	res := ta.Sync(context.Background(), syncPeriodic)
	if res.Fresh != 1 || res.Uploaded != 0 || fs.count() != 0 || !res.Retry() {
		t.Fatalf("unexpected result: %+v (%d uploads)", res, fs.count())
	}
	old := now.Add(-3 * time.Second)
	os.Chtimes(p, old, old)
	if res := ta.Sync(context.Background(), syncPeriodic); res.Uploaded != 1 {
		t.Fatalf("file not uploaded once settled: %+v", res)
	}
}

func TestNotLinked(t *testing.T) {
	fs := newFakeServer(t)
	ta := newTestApp(t, fs.URL)
	ta.store.Update(func(c *Config) { c.Token = "" })
	ta.writeRoster(t, "ACC", "v1")
	if res := ta.Sync(context.Background(), syncFull); res.Err != errNotLinked || fs.count() != 0 {
		t.Fatalf("unexpected result: %+v", res)
	}
}

// linkServer fakes the device-flow endpoints.
func linkServer(t *testing.T, pendingPolls int32, expire bool) (*httptest.Server, *int32) {
	t.Helper()
	var polls int32
	mux := http.NewServeMux()
	var srv *httptest.Server
	mux.HandleFunc("/api/uploader/link/start", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Device string }
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Device == "" || r.Method != http.MethodPost {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		json.NewEncoder(w).Encode(map[string]interface{}{
			"code": "ABCD-EFGH", "secret": "s3cr3t",
			"verifyUrl": srv.URL + "/link?code=ABCD-EFGH", "expiresIn": 600, "interval": 3,
		})
	})
	mux.HandleFunc("/api/uploader/link/poll", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Secret string }
		json.NewDecoder(r.Body).Decode(&in)
		if in.Secret != "s3cr3t" {
			http.Error(w, "unknown secret", http.StatusNotFound)
			return
		}
		n := atomic.AddInt32(&polls, 1)
		switch {
		case n <= pendingPolls:
			io.WriteString(w, `{"status":"pending"}`)
		case expire:
			http.Error(w, "expired", http.StatusGone)
		default:
			io.WriteString(w, `{"status":"approved","token":"nwu_new","user":"Mark"}`)
		}
	})
	srv = httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, &polls
}

func TestLinkFlow(t *testing.T) {
	srv, polls := linkServer(t, 2, false)
	ta := newTestApp(t, srv.URL)
	ta.store.Update(func(c *Config) { c.Token, c.User = "", "" })
	ta.linkPollEvery = 5 * time.Millisecond

	var announced *LinkStart
	user, err := ta.Link(context.Background(), func(s *LinkStart) { announced = s })
	if err != nil || user != "Mark" {
		t.Fatalf("Link = %q, %v", user, err)
	}
	if announced == nil || announced.Code != "ABCD-EFGH" || announced.VerifyURL != srv.URL+"/link?code=ABCD-EFGH" {
		t.Errorf("announce got %+v", announced)
	}
	if n := atomic.LoadInt32(polls); n != 3 {
		t.Errorf("polled %d times, want 3", n)
	}
	cfg := ta.store.Get()
	if cfg.Token != "nwu_new" || cfg.User != "Mark" {
		t.Errorf("token/user not saved: %+v", cfg)
	}
	if got := ta.StatusText(); got != "Linked as Mark" {
		t.Errorf("status = %q", got)
	}
}

func TestLinkInteractiveOpensBrowserAndRequestsUpload(t *testing.T) {
	srv, _ := linkServer(t, 1, false)
	ta := newTestApp(t, srv.URL)
	ta.store.Update(func(c *Config) { c.Token, c.User = "", "" })
	ta.linkPollEvery = 5 * time.Millisecond
	var opened string
	ta.openURL = func(u string) error { opened = u; return nil }

	ta.LinkInteractive(context.Background())
	if opened != srv.URL+"/link?code=ABCD-EFGH" {
		t.Errorf("browser opened %q", opened)
	}
	select {
	case mode := <-ta.requests:
		if mode != syncFull {
			t.Errorf("requested sync mode %d", mode)
		}
	default:
		t.Error("no upload requested after linking")
	}
}

func TestLinkExpired(t *testing.T) {
	srv, _ := linkServer(t, 1, true)
	ta := newTestApp(t, srv.URL)
	ta.store.Update(func(c *Config) { c.Token, c.User = "", "" })
	ta.linkPollEvery = 5 * time.Millisecond

	if _, err := ta.Link(context.Background(), func(*LinkStart) {}); err != ErrLinkExpired {
		t.Fatalf("want ErrLinkExpired, got %v", err)
	}
	if ta.store.Get().Token != "" {
		t.Error("token saved despite expiry")
	}

	ta.LinkInteractive(context.Background())
	last := ta.notes[len(ta.notes)-1]
	if last.title != "Link expired" {
		t.Errorf("last balloon = %+v", last)
	}
}

func TestLinkStartRejectsNonWebURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"code":"A","secret":"s","verifyUrl":"file:///C:/Windows/System32/calc.exe"}`)
	}))
	defer srv.Close()
	if _, err := NewClient(srv.URL, "1").LinkStart(context.Background(), "pc"); err == nil {
		t.Fatal("non-http verify URL was accepted")
	}
}

func TestConfigDefaultsAndEnvOverride(t *testing.T) {
	t.Setenv(serverEnvVar, "")
	path := filepath.Join(t.TempDir(), "sub", "config.json")
	store, warning, err := OpenStore(path)
	if err != nil || warning != "" {
		t.Fatal(err, warning)
	}
	if store.Server() != defaultServer {
		t.Errorf("default server = %q", store.Server())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("config not created: %v", err)
	}
	var onDisk map[string]interface{}
	if err := json.Unmarshal(raw, &onDisk); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"server", "token", "user", "wowPath", "uploaded"} {
		if _, ok := onDisk[key]; !ok {
			t.Errorf("config.json lacks %q", key)
		}
	}

	t.Setenv(serverEnvVar, "http://localhost:8787/")
	if store.Server() != "http://localhost:8787" {
		t.Errorf("env override = %q", store.Server())
	}
	store.Update(func(c *Config) { c.User = "x" })
	if store.Get().Server != defaultServer {
		t.Error("env override leaked into the config file")
	}
}

func TestCorruptConfigIsReset(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	os.WriteFile(path, []byte("{ not json"), 0o600)
	store, warning, err := OpenStore(path)
	if err != nil || warning == "" {
		t.Fatalf("err=%v warning=%q", err, warning)
	}
	if store.Get().Server != defaultServer {
		t.Error("defaults not applied")
	}
	if _, err := os.Stat(path + ".bad"); err != nil {
		t.Error("corrupt file was not kept as .bad")
	}
}

func TestForeverDirFrom(t *testing.T) {
	const want = `C:\Program Files (x86)\World of Warcraft\_forever_`
	for _, in := range []string{
		`C:\Program Files (x86)\World of Warcraft`,
		`C:\Program Files (x86)\World of Warcraft\`,
		`C:\Program Files (x86)\World of Warcraft\_retail_\`,
		`C:\Program Files (x86)\World of Warcraft\_classic_era_`,
		`C:\Program Files (x86)\World of Warcraft\_forever_`,
		`C:\Program Files (x86)\World of Warcraft\_forever_\`,
		`C:\Program Files (x86)\World of Warcraft\_forever_\Wow.exe`,
		`C:\Program Files (x86)\World of Warcraft\_retail_\Wow.exe`,
	} {
		if got := foreverDirFrom(in); got != want {
			t.Errorf("foreverDirFrom(%q) = %q", in, got)
		}
	}
	if got := foreverDirFrom("/games/wow/_retail_/"); got != "/games/wow/_forever_" {
		t.Errorf("forward slashes: %q", got)
	}
}

func TestIsForeverPath(t *testing.T) {
	cases := map[string]bool{
		`C:\Program Files (x86)\World of Warcraft\_forever_\Wow.exe`: true,
		`D:\Games\WoW\_FOREVER_\wow.exe`:                             true,
		`C:\Program Files (x86)\World of Warcraft\_retail_\Wow.exe`:  false,
		`C:\_forever_stuff\Wow.exe`:                                  false,
	}
	for in, want := range cases {
		if got := isForeverPath(in); got != want {
			t.Errorf("isForeverPath(%q) = %v", in, got)
		}
	}
}

func TestFindSavedFiles(t *testing.T) {
	ta := newTestApp(t, "http://unused.invalid")
	ta.writeRoster(t, "B_ACCOUNT", "b")
	ta.writeRoster(t, "A_ACCOUNT", "a")
	os.MkdirAll(filepath.Join(ta.wowDir, "WTF", "Account", "SavedVariables"), 0o755) // no roster inside
	files := findSavedFiles(ta.wowDir)
	if len(files) != 2 || files[0].Account != "A_ACCOUNT" || files[1].Account != "B_ACCOUNT" {
		t.Fatalf("unexpected files: %+v", files)
	}
	if got := findSavedFiles(filepath.Join(ta.wowDir, "missing")); got != nil {
		t.Errorf("missing folder: %+v", got)
	}
}

func TestEmbeddedIcon(t *testing.T) {
	for size, wantWidth := range map[int]byte{16: 16, 20: 20, 22: 24, 32: 32, 40: 48, 64: 48} {
		img, err := pickIconImage(iconICO, size)
		if err != nil {
			t.Fatal(err)
		}
		// Each image starts with a BITMAPINFOHEADER: size 40, then the width.
		if len(img) < 40 || img[0] != 40 || img[4] != wantWidth {
			t.Errorf("size %d: picked width %d, want %d", size, img[4], wantWidth)
		}
	}
	if _, err := pickIconImage([]byte("nope"), 16); err == nil {
		t.Error("garbage accepted as .ico")
	}
}

func TestRetryDelay(t *testing.T) {
	want := []time.Duration{5 * time.Second, 15 * time.Second, 45 * time.Second, 135 * time.Second, 5 * time.Minute, 5 * time.Minute}
	for i, w := range want {
		if got := retryDelay(i + 1); got != w {
			t.Errorf("retryDelay(%d) = %s, want %s", i+1, got, w)
		}
	}
}

func TestLogTruncation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uploader.log")
	os.WriteFile(path, make([]byte, logMaxSize+10), 0o644)
	l := NewLogger(path)
	l.Printf("hello")
	fi, err := os.Stat(path)
	if err != nil || fi.Size() > logKeepTail+100 {
		t.Fatalf("log not truncated: %v %d", err, fi.Size())
	}
}

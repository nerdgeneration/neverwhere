package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	appName       = "NeverwhereUploader"
	defaultServer = "https://neverwhereguild.eu"
	serverEnvVar  = "NEVERWHERE_SERVER"
)

// Config is the on-disk configuration and state (config.json).
type Config struct {
	Server  string `json:"server"`
	Token   string `json:"token"`
	User    string `json:"user"`
	WowPath string `json:"wowPath"`
	// Uploaded maps a SavedVariables file path to the SHA-256 of the content
	// that was last uploaded successfully.
	Uploaded map[string]string `json:"uploaded"`
	// LastUpload is the RFC 3339 time of the last successful upload; it only
	// feeds the status line in the tray menu.
	LastUpload string `json:"lastUpload,omitempty"`
}

func defaultConfig() Config {
	return Config{Server: defaultServer, Uploaded: map[string]string{}}
}

// Store is a concurrency-safe, file-backed Config.
type Store struct {
	mu   sync.Mutex
	path string
	cfg  Config
}

// appDir returns %APPDATA%\NeverwhereUploader (or the platform equivalent).
func appDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, appName), nil
}

// OpenStore loads the config at path, creating it with defaults when missing.
// An unreadable (corrupt) file is moved aside and replaced by defaults; the
// returned warning describes that, and is empty otherwise.
func OpenStore(path string) (s *Store, warning string, err error) {
	s = &Store{path: path, cfg: defaultConfig()}
	data, err := os.ReadFile(path)
	switch {
	case os.IsNotExist(err):
		return s, "", s.save()
	case err != nil:
		return nil, "", err
	}
	cfg := defaultConfig()
	if jerr := json.Unmarshal(data, &cfg); jerr != nil {
		bad := path + ".bad"
		_ = os.Remove(bad)
		_ = os.Rename(path, bad)
		warning = fmt.Sprintf("config was unreadable (%v); moved to %s and reset", jerr, bad)
		return s, warning, s.save()
	}
	if strings.TrimSpace(cfg.Server) == "" {
		cfg.Server = defaultServer
	}
	if cfg.Uploaded == nil {
		cfg.Uploaded = map[string]string{}
	}
	s.cfg = cfg
	return s, "", nil
}

// Path returns the location of the config file.
func (s *Store) Path() string { return s.path }

// Get returns a snapshot of the current config.
func (s *Store) Get() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.cfg
	c.Uploaded = make(map[string]string, len(s.cfg.Uploaded))
	for k, v := range s.cfg.Uploaded {
		c.Uploaded[k] = v
	}
	return c
}

// Update applies fn to the config and writes it to disk.
func (s *Store) Update(fn func(*Config)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&s.cfg)
	if s.cfg.Uploaded == nil {
		s.cfg.Uploaded = map[string]string{}
	}
	return s.save()
}

// Server returns the effective server base URL (no trailing slash). The
// NEVERWHERE_SERVER environment variable overrides the config file and is
// never written back to it.
func (s *Store) Server() string {
	if env := strings.TrimSpace(os.Getenv(serverEnvVar)); env != "" {
		return strings.TrimRight(env, "/")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.TrimRight(strings.TrimSpace(s.cfg.Server), "/")
}

// LastUploadTime parses Config.LastUpload; the zero time means "never".
func (c Config) LastUploadTime() time.Time {
	t, err := time.Parse(time.RFC3339, c.LastUpload)
	if err != nil {
		return time.Time{}
	}
	return t
}

// save writes the config atomically (temp file + rename). Caller holds mu.
func (s *Store) save() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(&s.cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

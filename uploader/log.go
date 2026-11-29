package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	logMaxSize  = 1 << 20   // truncate the log once it grows past 1 MB ...
	logKeepTail = 128 << 10 // ... keeping the most recent 128 KB
)

// Logger appends timestamped lines to a size-capped log file and optionally
// echoes them to a second writer (the console in command-line mode).
type Logger struct {
	mu   sync.Mutex
	path string
	echo io.Writer
}

// NewLogger returns a logger writing to path. An empty path disables the file.
func NewLogger(path string) *Logger { return &Logger{path: path} }

// Path returns the location of the log file.
func (l *Logger) Path() string { return l.path }

// SetEcho makes the logger copy every line to w as well.
func (l *Logger) SetEcho(w io.Writer) {
	l.mu.Lock()
	l.echo = w
	l.mu.Unlock()
}

// Printf logs one line.
func (l *Logger) Printf(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.echo != nil {
		fmt.Fprintln(l.echo, msg)
	}
	if l.path == "" {
		return
	}
	l.trim()
	_ = os.MkdirAll(filepath.Dir(l.path), 0o755)
	f, err := os.OpenFile(l.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	fmt.Fprintf(f, "%s %s\r\n", time.Now().Format("2006-01-02 15:04:05"), msg)
	_ = f.Close()
}

// trim cuts the log down to its tail once it exceeds logMaxSize.
func (l *Logger) trim() {
	fi, err := os.Stat(l.path)
	if err != nil || fi.Size() <= logMaxSize {
		return
	}
	data, err := os.ReadFile(l.path)
	if err != nil {
		return
	}
	if len(data) > logKeepTail {
		data = data[len(data)-logKeepTail:]
		// Start at a line boundary.
		for i, b := range data {
			if b == '\n' {
				data = data[i+1:]
				break
			}
		}
	}
	_ = os.WriteFile(l.path, data, 0o644)
}

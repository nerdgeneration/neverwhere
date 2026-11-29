package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Errors with a specific meaning in the server protocol. Anything else
// (network failures, 5xx, unexpected statuses) is considered transient.
var (
	ErrUnauthorized = errors.New("server rejected the upload token (401)")
	ErrForbidden    = errors.New("account is not authorised to upload (403)")
	ErrLinkExpired  = errors.New("link code expired")
)

// HTTPError is an unexpected HTTP status from the server.
type HTTPError struct {
	Status int
	Body   string
}

func (e *HTTPError) Error() string {
	if e.Body == "" {
		return fmt.Sprintf("server returned HTTP %d", e.Status)
	}
	return fmt.Sprintf("server returned HTTP %d: %s", e.Status, e.Body)
}

// LinkStart is the response of POST /api/uploader/link/start.
type LinkStart struct {
	Code      string `json:"code"`
	Secret    string `json:"secret"`
	VerifyURL string `json:"verifyUrl"`
	ExpiresIn int    `json:"expiresIn"` // seconds
	Interval  int    `json:"interval"`  // seconds between polls
}

// LinkPoll is the response of POST /api/uploader/link/poll.
type LinkPoll struct {
	Status string `json:"status"` // "pending" or "approved"
	Token  string `json:"token"`
	User   string `json:"user"`
}

// UploadResult is the response of POST /api/upload.
type UploadResult struct {
	OK      bool `json:"ok"`
	Guilds  int  `json:"guilds"`
	Members int  `json:"members"`
	Changed int  `json:"changed"`
}

// Client talks to the Neverwhere roster server.
type Client struct {
	Server  string // base URL without trailing slash
	Version string
	HTTP    *http.Client
}

// NewClient returns a client for the given server base URL.
func NewClient(server, version string) *Client {
	return &Client{
		Server:  strings.TrimRight(server, "/"),
		Version: version,
		HTTP:    &http.Client{Timeout: 60 * time.Second},
	}
}

func (c *Client) userAgent() string { return "uploader/" + c.Version }

// do sends a POST and returns the status and (size-limited) response body.
func (c *Client) do(ctx context.Context, path, contentType string, body []byte, header map[string]string) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Server+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("User-Agent", appName+"/"+c.Version)
	req.Header.Set("X-NW-Client", c.userAgent())
	for k, v := range header {
		req.Header.Set(k, v)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return 0, nil, err
	}
	return resp.StatusCode, data, nil
}

func (c *Client) postJSON(ctx context.Context, path string, in, out interface{}) error {
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	status, data, err := c.do(ctx, path, "application/json", body, nil)
	if err != nil {
		return err
	}
	if status == http.StatusGone {
		return ErrLinkExpired
	}
	if status != http.StatusOK {
		return httpError(status, data)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("invalid response from server: %v", err)
	}
	return nil
}

// LinkStart begins the device-link flow.
func (c *Client) LinkStart(ctx context.Context, device string) (*LinkStart, error) {
	var out LinkStart
	if err := c.postJSON(ctx, "/api/uploader/link/start", map[string]string{"device": device}, &out); err != nil {
		return nil, err
	}
	if out.Secret == "" || out.VerifyURL == "" {
		return nil, errors.New("invalid response from server: missing secret or verifyUrl")
	}
	if u, err := url.Parse(out.VerifyURL); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		// The URL is handed to the shell to open, so only ever accept web links.
		return nil, fmt.Errorf("server sent an unusable verify URL %q", out.VerifyURL)
	}
	return &out, nil
}

// LinkPoll asks whether the link was approved. It returns ErrLinkExpired on
// HTTP 410.
func (c *Client) LinkPoll(ctx context.Context, secret string) (*LinkPoll, error) {
	var out LinkPoll
	if err := c.postJSON(ctx, "/api/uploader/link/poll", map[string]string{"secret": secret}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Upload sends one SavedVariables file. It returns ErrUnauthorized on 401 and
// ErrForbidden on 403; any other error is worth retrying later.
func (c *Client) Upload(ctx context.Context, token, account string, body []byte) (*UploadResult, error) {
	status, data, err := c.do(ctx, "/api/upload", "text/plain; charset=utf-8", body, map[string]string{
		"Authorization": "Bearer " + token,
		"X-NW-Account":  account,
	})
	if err != nil {
		return nil, err
	}
	switch status {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return nil, ErrUnauthorized
	case http.StatusForbidden:
		return nil, ErrForbidden
	default:
		return nil, httpError(status, data)
	}
	var out UploadResult
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("invalid response from server: %v", err)
	}
	if !out.OK {
		return nil, fmt.Errorf("server did not accept the upload: %s", snippet(data))
	}
	return &out, nil
}

func httpError(status int, body []byte) error {
	return &HTTPError{Status: status, Body: snippet(body)}
}

// snippet makes a response body safe and short enough for logs and balloons.
func snippet(b []byte) string {
	s := strings.Join(strings.Fields(string(b)), " ")
	if len(s) > 160 {
		s = s[:160] + "..."
	}
	return s
}

// isPermanent reports whether retrying the same request is pointless.
func isPermanent(err error) bool {
	if errors.Is(err, ErrUnauthorized) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrLinkExpired) {
		return true
	}
	var he *HTTPError
	return errors.As(err, &he) && he.Status >= 400 && he.Status < 500 &&
		he.Status != http.StatusRequestTimeout && he.Status != http.StatusTooManyRequests
}

// hashBytes returns the hex SHA-256 of data.
func hashBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

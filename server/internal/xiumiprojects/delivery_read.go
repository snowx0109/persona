package xiumiprojects

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/nwverse/persona/server/internal/i18n"
)

// Why a part of an answer is missing. The page has words for each, so a part that could not be read is never shown as
// one that is empty.
const (
	whyOffline     = "offline"
	whyGone        = "gone"
	whyNoRepo      = "no_repo"
	whyNoFolder    = "no_folder"
	whyOutdated    = "outdated"
	whyNotStarted  = "not_started"
	whyNotRecorded = "not_recorded"
	whyTooLong     = "too_long"
	whyTimeout     = "timeout"
	whyUnavailable = "unavailable"
)

// maxAnswer bounds one inner answer in memory; maxParallel is how many computers and sessions are asked at once.
const (
	maxAnswer   = 32 << 20
	maxParallel = 4
)

var errAnswerTooLong = errors.New("the answer is too long")

// hubReader asks the hub's own routes on behalf of one request. The questions are clones of that request, so they carry
// its caller and its manager and pass the same checks as if the client had sent them.
type hubReader struct {
	routes http.Handler
	from   *http.Request
	lang   i18n.Lang
	// op names what is asked, so the hub answers a repeat with the first one's outcome. It is a UUID, or empty.
	op string
}

// refusal is an inner answer that was no success, kept whole so it can be passed on.
type refusal struct {
	status int
	code   string
	body   []byte
}

func (e *refusal) Error() string { return fmt.Sprintf("the hub answered %d %s", e.status, e.code) }

// why names the refusal for the page.
func why(err error) string {
	var no *refusal
	switch {
	case errors.Is(err, errAnswerTooLong):
		return whyTooLong
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
		return whyTimeout
	case !errors.As(err, &no):
		return whyUnavailable
	}
	switch no.code {
	case "not_git":
		return whyNoRepo
	case "no_folder":
		return whyNoFolder
	case "node_outdated":
		return whyOutdated
	case "timeout":
		return whyTimeout
	case "node_unreachable", "machine_offline", "node_reconnecting", "no_device", "assistant_offline":
		return whyOffline
	}
	switch no.status {
	case http.StatusServiceUnavailable:
		return whyOffline
	case http.StatusGatewayTimeout:
		return whyTimeout
	case http.StatusNotFound, http.StatusGone:
		return whyGone
	}
	return whyUnavailable
}

func (h hubReader) get(ctx context.Context, path string, query url.Values, out any) error {
	return h.ask(ctx, http.MethodGet, path, query, nil, out)
}

func (h hubReader) ask(ctx context.Context, method, path string, query url.Values, in, out any) error {
	at, err := url.Parse(path)
	if err != nil {
		return err
	}
	at.RawQuery = query.Encode()
	r := h.from.Clone(ctx)
	r.Method, r.URL, r.RequestURI = method, at, at.RequestURI()
	r.Body, r.ContentLength = http.NoBody, 0
	// These describe the outer answer: a compressed, partial or unchanged inner one could not be read here.
	// The operation id names the outer request: the hub would take a second inner write under it for a repeat of the first.
	for _, name := range []string{"Accept-Encoding", "Range", "If-None-Match", "If-Modified-Since", "If-Range", "Content-Length", "X-Persona-Op-Id"} {
		r.Header.Del(name)
	}
	if h.op != "" {
		r.Header.Set("X-Persona-Op-Id", h.op)
	}
	if in != nil {
		body, err := json.Marshal(in)
		if err != nil {
			return err
		}
		r.Body, r.ContentLength = io.NopCloser(bytes.NewReader(body)), int64(len(body))
		r.Header.Set("Content-Type", "application/json")
	}
	rec := &recorder{header: http.Header{}, lang: h.lang}
	if err := h.serve(rec, r); err != nil {
		return err
	}
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case rec.over:
		return errAnswerTooLong
	case rec.status != 0 && rec.status/100 != 2:
		var body struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(rec.body.Bytes(), &body)
		return &refusal{rec.status, body.Code, rec.body.Bytes()}
	}
	return json.Unmarshal(rec.body.Bytes(), out)
}

// serve runs the route on a goroutine of ours, where a panic would end the hub instead of the one request.
func (h hubReader) serve(rec *recorder, r *http.Request) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("the route failed: %v", p)
		}
	}()
	h.routes.ServeHTTP(rec, r)
	return nil
}

// recorder keeps an inner answer in memory. It carries the request's language, which routes read from their writer.
type recorder struct {
	header http.Header
	status int
	body   bytes.Buffer
	over   bool
	lang   i18n.Lang
}

func (w *recorder) Header() http.Header { return w.header }
func (w *recorder) Lang() i18n.Lang     { return w.lang }

func (w *recorder) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}

func (w *recorder) Write(p []byte) (int, error) {
	w.WriteHeader(http.StatusOK)
	if w.body.Len()+len(p) > maxAnswer {
		w.over = true
		return 0, errAnswerTooLong
	}
	return w.body.Write(p)
}

// each runs do for 0..n-1, a few at a time, and returns when all are done.
func each(n int, do func(i int)) {
	var wg sync.WaitGroup
	gate := make(chan struct{}, maxParallel)
	for i := range n {
		gate <- struct{}{}
		wg.Go(func() {
			defer func() { <-gate }()
			do(i)
		})
	}
	wg.Wait()
}

func sessionPath(machine, session, rest string) string {
	return "/api/v1/sessions/" + url.PathEscape(machine) + "/" + url.PathEscape(session) + rest
}

func machinePath(machine, rest string) string {
	return "/api/v1/machines/" + url.PathEscape(machine) + rest
}

func first(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

package xiumiprojects

import (
	"cmp"
	"context"
	"maps"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/nwverse/persona/server/internal/proto"
	"github.com/nwverse/persona/server/internal/spendcap"
)

// Whether a session's tokens are in the totals: all of them, some, or none.
const (
	usageCounted = "counted"
	usagePartial = "partial"
	usageMissing = "missing"
)

// A session is read in pages of its history. maxPages covers a few thousand turns; a longer session is counted in part
// and says so.
const (
	turnsPerPage = "50"
	maxPages     = 60
	maxPriced    = 100
	maxModelID   = 200
)

// What a model id carries besides the model: Bedrock's vendor prefix and version, Vertex's date, a snapshot's date. The
// price list knows the bare id, as the page's own reply costs do.
var (
	vendorPrefix = regexp.MustCompile(`(?i)^(?:[a-z]+\.)?anthropic\.`)
	vertexDate   = regexp.MustCompile(`@[^@]*$`)
	bedrockRev   = regexp.MustCompile(`(?i)-v\d+:\d+(\[[^\]]*\])?$`)
	snapshotDate = regexp.MustCompile(`(.)-(?:\d{8}|\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?:-\d{1,2})?(\[[^\]]*\])?$`)
)

// usagePart sums the tokens of the task's sessions, each counted whole. Tokens and CostUSD are null when nothing was
// counted: a number that is not known is never a zero. CostUSD adds up the models with a known price, and CostPartial
// says some tokens have none.
type usagePart struct {
	Partial     bool         `json:"partial"`
	Total       int          `json:"sessions_total"`
	Counted     int          `json:"sessions_counted"`
	Tokens      *tokens      `json:"tokens"`
	CostUSD     *float64     `json:"cost_usd"`
	CostPartial bool         `json:"cost_partial"`
	Runs        []runUsage   `json:"runs"`
	Models      []modelUsage `json:"models"`
}

type runUsage struct {
	N           int          `json:"n"`
	Role        string       `json:"role"`
	MachineID   string       `json:"machine_id"`
	SessionID   string       `json:"session_id"`
	State       string       `json:"state"`
	Reason      string       `json:"reason,omitempty"`
	Running     bool         `json:"running,omitempty"`
	Tokens      *tokens      `json:"tokens"`
	CostUSD     *float64     `json:"cost_usd"`
	CostPartial bool         `json:"cost_partial"`
	Models      []modelUsage `json:"models"`
}

type modelUsage struct {
	// Model is empty when the transcript did not say.
	Model   string   `json:"model"`
	Fast    bool     `json:"fast,omitempty"`
	Tokens  tokens   `json:"tokens"`
	CostUSD *float64 `json:"cost_usd"`
}

// tokens counts Input without the cache; CacheWrite includes CacheWrite1h.
type tokens struct {
	Input        int64 `json:"input"`
	Output       int64 `json:"output"`
	CacheRead    int64 `json:"cache_read"`
	CacheWrite   int64 `json:"cache_write"`
	CacheWrite1h int64 `json:"cache_write_1h"`
	Total        int64 `json:"total"`
}

type modelKey struct {
	model string
	fast  bool
}

type reportKey struct {
	id string
	modelKey
}

// tally adds up one session's usage entries. Several items may repeat a sub-agent's report under one id, each with the
// counts so far, so a report counts once at its largest.
type tally struct {
	seen    map[string]bool
	sums    map[modelKey]tokens
	reports map[reportKey]tokens
}

type historyPage struct {
	Items []struct {
		ID    string             `json:"id"`
		Seq   int64              `json:"seq"`
		Usage []proto.TokenUsage `json:"usage"`
		Fold  *struct {
			Usage []proto.TokenUsage `json:"usage"`
		} `json:"fold"`
	} `json:"items"`
	HasMore       bool  `json:"has_more"`
	NextBeforeSeq int64 `json:"next_before_seq"`
}

func readUsage(ctx context.Context, hub hubReader, runs runsPart) usagePart {
	reading, stop := context.WithTimeout(ctx, usageWait)
	defer stop()
	// A run that never started has no session, so nothing of it is missing.
	started := slices.DeleteFunc(slices.Clone(runs.Items), func(r run) bool { return r.SessionID == "" })
	older := runs.Total - len(runs.Items)
	out := usagePart{Total: older + len(started), Partial: older > 0, Runs: make([]runUsage, len(started))}
	each(len(started), func(i int) { out.Runs[i] = started[i].usage(reading, hub) })
	prices := readPrices(ctx, hub, out.Runs)
	all := map[modelKey]tokens{}
	for i := range out.Runs {
		r := &out.Runs[i]
		if r.State != usageCounted {
			out.Partial = true
		}
		if r.State != usageMissing {
			out.Counted++
		}
		r.Tokens, r.CostUSD, r.CostPartial = priceAll(r.Models, prices)
		for _, m := range r.Models {
			key := modelKey{m.Model, m.Fast}
			all[key] = all[key].plus(m.Tokens)
		}
	}
	out.Models = modelRows(all)
	out.Tokens, out.CostUSD, out.CostPartial = priceAll(out.Models, prices)
	return out
}

// usage reads a session's history from its end to its start. What was read before a page failed still counts, in part.
func (r run) usage(ctx context.Context, hub hubReader) runUsage {
	out := runUsage{N: r.N, Role: r.Role, MachineID: r.MachineID, SessionID: r.SessionID, Running: r.Running, State: usageMissing, Models: []modelUsage{}}
	sum := tally{map[string]bool{}, map[modelKey]tokens{}, map[reportKey]tokens{}}
	out.Reason = sum.read(ctx, hub, r)
	out.Models = modelRows(sum.byModel())
	switch {
	case len(out.Models) == 0 && out.Reason == "":
		out.Reason = whyNotRecorded
	case len(out.Models) == 0:
	case out.Reason == "":
		out.State = usageCounted
	default:
		out.State = usagePartial
	}
	return out
}

// read returns why it stopped before the start of the history, or "".
func (t tally) read(ctx context.Context, hub hubReader, r run) string {
	query := url.Values{"fold_work": {"1"}, "turns": {turnsPerPage}, "lazy_images": {"1"}, "include_before_clear": {"1"}}
	var last int64
	for range maxPages {
		var page historyPage
		if err := hub.get(ctx, sessionPath(r.MachineID, r.SessionID, "/items"), query, &page); err != nil {
			return why(err)
		}
		for _, item := range page.Items {
			if item.ID != "" && t.seen[item.ID] {
				continue
			}
			t.seen[item.ID] = true
			t.add(item.Usage)
			if item.Fold != nil {
				t.add(item.Fold.Usage)
			}
		}
		if !page.HasMore {
			return ""
		}
		next := page.NextBeforeSeq
		if len(page.Items) > 0 {
			next = page.Items[0].Seq
		}
		if next <= 0 || last != 0 && next >= last {
			return whyUnavailable
		}
		last = next
		query.Set("before_seq", strconv.FormatInt(next, 10))
	}
	return whyTooLong
}

func (t tally) add(entries []proto.TokenUsage) {
	for _, u := range entries {
		key := modelKey{bareModel(u.Model), u.Fast}
		got := tokens{
			Input: max(u.Input, 0), Output: max(u.Output, 0), CacheRead: max(u.CacheRead, 0),
			CacheWrite: max(u.CacheWrite, 0), CacheWrite1h: max(u.CacheWrite1h, 0),
		}
		if u.ID == "" {
			t.sums[key] = t.sums[key].plus(got)
			continue
		}
		report := reportKey{u.ID, key}
		t.reports[report] = t.reports[report].largest(got)
	}
}

func (t tally) byModel() map[modelKey]tokens {
	out := maps.Clone(t.sums)
	for report, got := range t.reports {
		out[report.modelKey] = out[report.modelKey].plus(got)
	}
	return out
}

func (t tokens) plus(o tokens) tokens {
	return tokens{
		t.Input + o.Input, t.Output + o.Output, t.CacheRead + o.CacheRead, t.CacheWrite + o.CacheWrite,
		t.CacheWrite1h + o.CacheWrite1h, 0,
	}.totalled()
}

func (t tokens) largest(o tokens) tokens {
	return tokens{
		max(t.Input, o.Input), max(t.Output, o.Output), max(t.CacheRead, o.CacheRead), max(t.CacheWrite, o.CacheWrite),
		max(t.CacheWrite1h, o.CacheWrite1h), 0,
	}.totalled()
}

func (t tokens) totalled() tokens {
	t.Total = t.Input + t.Output + t.CacheRead + t.CacheWrite
	return t
}

// modelRows lists the models that used tokens, the most first.
func modelRows(sums map[modelKey]tokens) []modelUsage {
	rows := []modelUsage{}
	for key, sum := range sums {
		if sum.Total > 0 {
			rows = append(rows, modelUsage{Model: key.model, Fast: key.fast, Tokens: sum})
		}
	}
	slices.SortFunc(rows, func(a, b modelUsage) int {
		return cmp.Or(cmp.Compare(b.Tokens.Total, a.Tokens.Total), strings.Compare(a.Model, b.Model), boolRank(a.Fast)-boolRank(b.Fast))
	})
	return rows
}

func boolRank(b bool) int {
	if b {
		return 1
	}
	return 0
}

// readPrices asks the model catalog. Without an answer nothing has a price, and the tokens are shown alone.
func readPrices(ctx context.Context, hub hubReader, runs []runUsage) map[string]*proto.ModelPrice {
	ctx, stop := context.WithTimeout(ctx, runsWait)
	defer stop()
	ids := []string{}
	for _, r := range runs {
		for _, m := range r.Models {
			if m.Model != "" && len(m.Model) <= maxModelID && !slices.Contains(ids, m.Model) && len(ids) < maxPriced {
				ids = append(ids, m.Model)
			}
		}
	}
	prices := map[string]*proto.ModelPrice{}
	if len(ids) == 0 {
		return prices
	}
	var out struct {
		Models []struct {
			ID    string            `json:"id"`
			Price *proto.ModelPrice `json:"price"`
		} `json:"models"`
	}
	in := map[string][]string{"ids": ids}
	if err := hub.ask(ctx, http.MethodPost, "/api/v1/launchers/catalog", nil, in, &out); err != nil {
		return prices
	}
	for _, m := range out.Models {
		prices[m.ID] = m.Price
	}
	return prices
}

// priceAll prices the rows in place and adds them up.
func priceAll(rows []modelUsage, prices map[string]*proto.ModelPrice) (sum *tokens, cost *float64, partial bool) {
	for i := range rows {
		row := &rows[i]
		if sum == nil {
			sum = &tokens{}
		}
		*sum = sum.plus(row.Tokens)
		if row.CostUSD = row.price(prices[row.Model]); row.CostUSD == nil {
			partial = true
			continue
		}
		if cost == nil {
			cost = new(float64)
		}
		*cost += *row.CostUSD
	}
	return sum, cost, partial
}

// price is nil unless every kind of token used has one. The fast speed costs more than the listed price by an amount
// the catalog does not say.
func (m modelUsage) price(p *proto.ModelPrice) *float64 {
	t := m.Tokens
	write := t.CacheWrite > t.CacheWrite1h
	hour := t.CacheWrite1h > 0
	switch {
	case p == nil || m.Fast,
		t.Input > 0 && !(p.Input > 0), t.Output > 0 && !(p.Output > 0),
		t.CacheRead > 0 && p.CacheRead == nil,
		write && p.CacheWrite == nil,
		hour && p.CacheWrite1h == nil && p.CacheWrite == nil:
		return nil
	}
	cost := spendcap.EstimateCostUSD(p, t.Input, t.Output, t.CacheRead, t.CacheWrite, t.CacheWrite1h)
	if math.IsNaN(cost) || math.IsInf(cost, 0) {
		return nil
	}
	return &cost
}

func bareModel(id string) string {
	id = strings.TrimSpace(id)
	s := id[strings.LastIndex(id, "/")+1:]
	s = vendorPrefix.ReplaceAllString(s, "")
	s = vertexDate.ReplaceAllString(s, "")
	s = bedrockRev.ReplaceAllString(s, "$1")
	s = snapshotDate.ReplaceAllString(s, "$1$2")
	return first(s, id)
}

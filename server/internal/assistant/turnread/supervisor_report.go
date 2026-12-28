package turnread

import (
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/nwverse/persona/server/internal/compat"
	"github.com/nwverse/persona/server/internal/proto"
	"github.com/nwverse/persona/server/internal/textfmt"
)

// SupervisorReport is what an Agent's report_to_supervisor call says; nil for any other item.
func SupervisorReport(it proto.Item) json.RawMessage {
	if it.Kind != proto.KindToolUse {
		return nil
	}
	name, args := compat.MCPToolIdentity(it.ToolName), it.ToolInput
	if inner, innerArgs, ok := compat.FoldInnerCall(it.ToolName, args); ok {
		name, args = inner, innerArgs
	}
	if name == "report_to_supervisor" {
		return args
	}
	return nil
}

// ReportEvidence is a report's evidence as it is kept: up to 8 entries that say something, each clipped.
func ReportEvidence(evidence []string) []string {
	normalized := make([]string, 0, len(evidence))
	for _, item := range evidence {
		item = textfmt.Clip(strings.TrimSpace(item), 300)
		if item != "" && len(normalized) < 8 {
			normalized = append(normalized, item)
		}
	}
	return normalized
}

// DoneReportIndex finds a done report's tool call. For a live report, at selects the matching call if a turn repeated
// the same report text, and supplied evidence breaks a tie between parallel calls. WorkDone omits that filter and finds
// the latest non-error done report so it reuses the same identity.
func DoneReportIndex(items []proto.Item, text string, at time.Time, evidence ...[]string) int {
	best := -1
	bestDelta := time.Duration(1<<63 - 1)
	for i := len(items) - 1; i >= 0; i-- {
		it := items[i]
		if it.Role != "assistant" {
			continue
		}
		var report struct {
			Kind     string   `json:"kind"`
			Text     string   `json:"text"`
			Evidence []string `json:"evidence"`
		}
		if json.Unmarshal(SupervisorReport(it), &report) != nil || report.Kind != "done" {
			continue
		}
		if text != "" && textfmt.Clip(strings.TrimSpace(report.Text), 2000) != text {
			continue
		}
		if len(evidence) > 0 && !slices.Equal(ReportEvidence(report.Evidence), ReportEvidence(evidence[0])) {
			continue
		}
		failed := false
		for _, result := range items[i+1:] {
			if result.Kind == proto.KindToolResult && result.ToolUseID == it.ToolUseID {
				failed = result.IsError
				break
			}
		}
		if failed {
			continue
		}
		if !at.IsZero() && !it.TS.IsZero() {
			delta := it.TS.Sub(at)
			if delta < 0 {
				delta = -delta
			}
			if delta < bestDelta {
				best, bestDelta = i, delta
			}
		} else if best == -1 {
			best = i
		}
	}
	return best
}

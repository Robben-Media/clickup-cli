package cmd

import (
	"context"
	"os"
	"strings"
	"testing"
)

func TestEmailSendRejectsAmbiguousEnvelopeBeforeOpeningBrowser(t *testing.T) {
	for _, tc := range []struct{ flag, value string }{
		{"task", "../foo"},
		{"from", "sender@example.org\nCc: a@example.org"},
		{"to", "a@example.org,b@example.org"},
		{"to", "Display <other@example.org>"},
		{"subject", "hello\r\nBcc: other@example.org"},
		{"subject", " "},
		{"body", "  "},
	} {
		t.Run(tc.flag+"-"+tc.value, func(t *testing.T) {
			cmd := EmailSendCmd{TaskID: "abc123", From: "sender@example.org", To: "one@example.org", Subject: "Hello", Body: "Test"}
			switch tc.flag {
			case "task":
				cmd.TaskID = tc.value
			case "from":
				cmd.From = tc.value
			case "to":
				cmd.To = tc.value
			case "subject":
				cmd.Subject = tc.value
			case "body":
				cmd.Body = tc.value
			}
			err := cmd.Run(context.Background())
			if err == nil || !strings.Contains(err.Error(), tc.flag) {
				t.Fatalf("want invalid %s, got %v", tc.flag, err)
			}
		})
	}
}

func TestEmailPreviewNeedsNoSessionAndCreatesNoState(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("PATH", "")
	if err := Execute([]string{"email", "send", "abc123", "--from=sender@example.org", "--to=one@example.org", "--subject=Hello", "--body=Test", "--json"}); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(home)
	if err != nil || len(entries) > 0 {
		t.Fatalf("unexpected state %v, %v", entries, err)
	}
}

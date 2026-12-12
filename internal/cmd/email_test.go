package cmd

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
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

func TestEmailRejectsLongStdinEvenWhenNewlineHitsLimit(t *testing.T) {
	input, err := os.CreateTemp(t.TempDir(), "body")
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	if _, err := input.WriteString(strings.Repeat("x", 65536) + "\napproved ending"); err != nil {
		t.Fatal(err)
	}
	if _, err := input.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	orig := os.Stdin
	os.Stdin = input
	defer func() { os.Stdin = orig }()
	cmd := EmailSendCmd{TaskID: "abc123", From: "sender@example.org", To: "one@example.org", Subject: "Hello", Body: "-"}
	if err := cmd.Run(context.Background()); err == nil || !strings.Contains(err.Error(), "64 KiB") {
		t.Fatalf("want size error, got %v", err)
	}
}

func TestEmailUnknownBrowserOutcomeStopsWithoutRetry(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX executable fixture")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("PATH", home)
	if err := os.WriteFile(filepath.Join(home, "node"), []byte("#!/bin/sh\nif test -e already; then echo '{\"status\":\"ok\"}'; else : >already; exit 2; fi\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	cmd := EmailSendCmd{TaskID: "abc123", From: "sender@example.org", To: "one@example.org", Subject: "Hello", Body: "Test", Send: true}
	err := cmd.Run(context.Background())
	if err == nil || !strings.Contains(err.Error(), "Do not retry") {
		t.Fatalf("want ambiguous outcome, got %v", err)
	}
}

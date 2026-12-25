package cmd

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/mail"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/builtbyrobben/clickup-cli/internal/config"
	"github.com/builtbyrobben/clickup-cli/internal/outfmt"
)

type EmailCmd struct {
	Login EmailLoginCmd `cmd:"" help:"Open the dedicated ClickUp browser profile for sign-in"`
	Send  EmailSendCmd  `cmd:"" help:"Preview one task email locally. Add --send CODE from the preview to send it in ClickUp"`
}

type EmailLoginCmd struct{}

type EmailSendCmd struct {
	TaskID  string  `arg:"" help:"Native ClickUp task ID" json:"task_id"`
	From    string  `required:"" help:"Exact linked sender address" json:"from"`
	To      string  `required:"" help:"One recipient address" json:"to"`
	Subject string  `required:"" help:"Single-line subject" json:"subject"`
	Body    string  `required:"" help:"Plain text or - to read from stdin" json:"body,omitempty"`
	Send    *string `placeholder:"CODE" help:"Send this email once. CODE comes from its preview and stops matching if anything in the email changes" json:"-"`
}

var taskEmailID = regexp.MustCompile(`^[a-zA-Z0-9]+$`)

func (cmd *EmailSendCmd) validate() error {
	if !taskEmailID.MatchString(cmd.TaskID) {
		return errors.New("use a native alphanumeric task ID")
	}
	for field, value := range map[string]string{"from": cmd.From, "to": cmd.To} {
		a, err := mail.ParseAddress(value)
		if err != nil || a.Address != value || strings.ContainsAny(value, " ,;<>\t\n\r\"") || !utf8.ValidString(value) {
			return fmt.Errorf("%s must be one bare email address", field)
		}
	}
	if !utf8.ValidString(cmd.Subject) || strings.TrimSpace(cmd.Subject) == "" || strings.IndexFunc(cmd.Subject, unicode.IsControl) >= 0 {
		return errors.New("subject must be one nonempty line")
	}
	const maxBody = 64 * 1024
	if cmd.Body == "-" {
		b, err := io.ReadAll(io.LimitReader(os.Stdin, maxBody+1))
		if err != nil {
			return fmt.Errorf("read body: %w", err)
		}
		if len(b) > maxBody {
			return errors.New("body exceeds 64 KiB")
		}
		cmd.Body = string(b)
	}
	cmd.Body = strings.TrimSuffix(strings.ReplaceAll(cmd.Body, "\r\n", "\n"), "\n")
	if strings.TrimSpace(cmd.Body) == "" || !utf8.ValidString(cmd.Body) || len(cmd.Body) > maxBody ||
		strings.IndexFunc(cmd.Body, func(r rune) bool { return r != '\n' && unicode.IsControl(r) }) >= 0 {
		return errors.New("body must be nonempty UTF-8 plain text up to 64 KiB without control characters other than newlines")
	}
	return nil
}

// code identifies exactly what goes out. Call it after validate, which reads
// the body from stdin and normalizes its newlines.
func (cmd *EmailSendCmd) code() (string, error) {
	envelope, err := json.Marshal([]string{cmd.TaskID, cmd.From, cmd.To, cmd.Subject, cmd.Body})
	if err != nil {
		return "", fmt.Errorf("encode task email: %w", err)
	}
	sum := sha256.Sum256(envelope)
	return hex.EncodeToString(sum[:4]), nil
}

const signatureNote = "ClickUp may add the sending account's signature, which this preview cannot show."

func (cmd EmailSendCmd) Run(ctx context.Context) error {
	if err := cmd.validate(); err != nil {
		return newUsageError(err)
	}
	code, err := cmd.code()
	if err != nil {
		return err
	}
	status := "preview"
	if cmd.Send != nil {
		if subtle.ConstantTimeCompare([]byte(*cmd.Send), []byte(code)) != 1 {
			return newUsageError(errors.New("nothing was sent. The --send code does not match this email. Preview it again, check it and use the code from that preview"))
		}
		if err := runEmailBrowser(ctx, &cmd); err != nil {
			return err
		}
		status = "recorded"
		code = ""     // Only a preview hands out a code.
		cmd.Body = "" // Keep sent content out of automation logs.
	}
	if code != "" && (outfmt.IsJSON(ctx) || outfmt.IsPlain(ctx)) {
		fmt.Fprintln(os.Stderr, signatureNote)
	}
	if outfmt.IsJSON(ctx) {
		return outfmt.WriteJSON(os.Stdout, struct {
			Status string `json:"status"`
			Code   string `json:"code,omitempty"`
			EmailSendCmd
		}{status, code, cmd})
	}
	if outfmt.IsPlain(ctx) {
		return outfmt.WritePlain(os.Stdout, []string{"STATUS", "TASK", "FROM", "TO", "SUBJECT", "BODY", "CODE"}, [][]string{{status, cmd.TaskID, cmd.From, cmd.To, cmd.Subject, strconv.Quote(cmd.Body), code}})
	}
	fmt.Printf("%s  task %s\nFrom: %s\nTo: %s\nSubject: %s\n\n%s\n", status, cmd.TaskID, cmd.From, cmd.To, cmd.Subject, cmd.Body)
	if code != "" {
		fmt.Printf("\nThis preview sent nothing. To send this email, repeat the command with --send %s\n%s\n", code, signatureNote)
	}
	return nil
}

func (*EmailLoginCmd) Run(ctx context.Context) error {
	fmt.Fprintln(os.Stderr, "Sign in to ClickUp in the dedicated browser window, then close it.")
	return runEmailBrowser(ctx, nil)
}

//go:embed email.cjs
var emailDriver string

func runEmailBrowser(ctx context.Context, msg *EmailSendCmd) error {
	dir, err := config.EnsureConfigDir()
	if err != nil {
		return err
	}
	if !filepath.IsAbs(dir) {
		return errors.New("email requires an absolute configuration directory")
	}
	data, err := json.Marshal(msg)
	if err != nil {
		return fmt.Errorf("encode task email: %w", err)
	}
	timeout := 3 * time.Minute
	if msg == nil {
		timeout = 15 * time.Minute
	}
	timed, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	// Send message contents through a pipe. Never pass API keys or Node startup hooks to the browser.
	child := exec.CommandContext(timed, "node", "-e", emailDriver) // #nosec G204 -- embedded program only, never user input
	child.Dir = dir
	child.Cancel = func() error { return child.Process.Signal(os.Interrupt) }
	child.WaitDelay = 4 * time.Second
	child.Stdin = bytes.NewReader(data)
	for _, k := range []string{"HOME", "PATH", "TMPDIR", "SystemRoot", "LOCALAPPDATA", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "PLAYWRIGHT_BROWSERS_PATH", "CLICKUP_PLAYWRIGHT_DIR"} {
		if val, ok := os.LookupEnv(k); ok {
			child.Env = append(child.Env, k+"="+val)
		}
	}
	child.Env = append(child.Env, "CLICKUP_EMAIL_COMMAND_PID="+strconv.Itoa(os.Getpid()))
	response, err := child.Output()
	if errors.Is(err, exec.ErrNotFound) {
		return errors.New("email requires Node.js on PATH")
	}
	if err != nil {
		if msg == nil {
			return errors.New("login window stopped unexpectedly")
		}
		return errors.New("send outcome unknown. Check the task and Sent mail. Do not retry")
	}
	var result struct {
		Status  string `json:"status"`
		Problem string `json:"problem"`
	}
	if json.Unmarshal(response, &result) != nil || result.Status != "ok" {
		if result.Problem != "" {
			return fmt.Errorf("email: %s", result.Problem)
		}
		return errors.New("unknown browser result. Check the task and Sent mail. Do not retry")
	}
	return nil
}

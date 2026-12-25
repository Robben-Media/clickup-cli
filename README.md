# clickup-cli

Command-line interface for ClickUp project management. Manage tasks, spaces, lists, comments, and time tracking from your terminal.

## Installation

### Download binary

Download the latest release from [GitHub Releases](https://github.com/Robben-Media/clickup-cli/releases).

### Build from source

```bash
git clone https://github.com/Robben-Media/clickup-cli.git
cd clickup-cli
make build
```

The binary is `bin/clickup-cli`.

### Agent skill

Claude Code loads `.claude/skills/clickup` when you work in this checkout.

To install the skill globally:

```bash
git clone --depth 1 https://github.com/Robben-Media/clickup-cli.git /tmp/clickup-cli
mkdir -p ~/.claude/skills
cp -R /tmp/clickup-cli/.claude/skills/clickup ~/.claude/skills/clickup
```

Use that skill for ClickUp work. Do not treat `AGENTS.md` as a job to extend the CLI unless that is the task.

## Configuration

clickup-cli requires a ClickUp API key and a Team ID.

**Environment variables (recommended for CI/scripts):**

```bash
export CLICKUP_API_KEY="your-api-key"
export CLICKUP_TEAM_ID="your-team-id"
```

**Keyring + config storage (recommended for interactive use):**

```bash
# Store API key in system keyring
clickup-cli auth set-key --stdin

# Store Team ID in config file
clickup-cli auth set-team YOUR_TEAM_ID
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `CLICKUP_API_KEY` | API key (overrides keyring) |
| `CLICKUP_TEAM_ID` | Team ID (overrides config file) |
| `CLICKUP_CLI_COLOR` | Color output: `auto`, `always`, `never` |
| `CLICKUP_CLI_OUTPUT` | Default output mode: `json`, `plain` |
| `CLICKUP_UPDATE_REPO` | Override the update repository (`owner/repository`) |
| `GITHUB_TOKEN` / `GH_TOKEN` | Optional GitHub token for update requests |

## Global Flags

| Flag | Description |
|------|-------------|
| `--json` | Output JSON to stdout (best for scripting) |
| `--plain` | Output stable, parseable text (TSV; no colors) |
| `--color` | Color output: `auto`, `always`, `never` |
| `--verbose` | Enable verbose logging |
| `--force` | Skip confirmations for destructive commands |
| `--no-input` | Never prompt; fail instead (useful for CI) |

## Commands

### email

`email send` previews a single plain-text email locally. The preview ends with a short code for that exact task, sender, recipient, subject and body. To send, check the preview and repeat the command with `--send CODE`. If anything in the email changed since the preview, the command stops and sends nothing. The command uses ClickUp's English task email composer. It needs an existing linked sender and a dedicated signed-in browser profile on the machine that sends the mail. The API key does not sign in to the composer.

```bash
clickup-cli email send TASKID --from sender@example.org --to recipient@example.org \
  --subject "Project update" --body - < message.txt
clickup-cli email send TASKID --from sender@example.org --to recipient@example.org \
  --subject "Project update" --body - --send CODE < message.txt
```

For browser setup, install Node.js and Playwright with Chromium on Linux or Chrome on macOS. Set `CLICKUP_PLAYWRIGHT_DIR` to the absolute path of the installed `playwright` package directory, or install the package under the CLI configuration directory. Run `clickup-cli email login` in a graphical session. Sign in, wait for the workspace to load, and close that window. Keep the private `email-profile` directory outside Git. Use the same OS account for sending. Preview needs no browser.

Only use `--send` for approved mail. Use a native task ID, one bare address in each field and a body up to 64 KiB before newline normalization. The sender needs a unique display name. In plain output the body is a quoted string with escaped newlines. ClickUp may add the linked account's configured signature, which the preview cannot show. An existing draft, an attachment, a Cc or Bcc entry, a picture or hidden text in the message, or an ambiguous sender blocks sending. Check the task for a partial draft after an error.

A `recorded` result means ClickUp displayed a new outgoing entry whose own time label says it was just made, and showed it again without an error when the command opened the task a second time. Anything else leaves the outcome unknown. Check the mailbox for delivery. Before clicking Send the CLI reserves a local fingerprint of the task and message in the profile. Even an uncertain attempt blocks identical submissions from that profile. Other profiles and manual sends do not share this protection, but the command also stops when the task already shows the same email. If it has to go out again, send it by hand in ClickUp. After an interruption or uncertain result, check the task and Sent mail before doing anything else.

Run offline browser tests with `node --test internal/cmd/email_browser_test.cjs` using the Playwright installation above and `CLICKUP_PLAYWRIGHT_DIR`.

### auth

Manage authentication credentials.

```bash
# Store API key in system keyring
clickup-cli auth set-key --stdin

# Store Team ID in config
clickup-cli auth set-team 1234567

# Check authentication status
clickup-cli auth status

# Remove stored credentials
clickup-cli auth remove
```

### update

Install the latest `Robben-Media/clickup-cli` release. The updater downloads the archive for the current platform, requires `checksums.txt`, verifies its SHA-256 checksum, and then safely replaces the current executable.

```bash
# Install the latest verified release
clickup-cli update

# Check without changing the executable
clickup-cli update --check

# Replace a development or dirty build
clickup-cli update --force-binary

# Preserved read-only forms
clickup-cli update status
clickup-cli update check

# Machine-readable check output
clickup-cli --json update --check
```

The updater does not run Homebrew, Docker, or another package manager. Set `GITHUB_TOKEN` or `GH_TOKEN` when authenticated GitHub requests are needed. `CLICKUP_UPDATE_REPO=owner/repository` can select a different release repository for controlled use.

### tasks

Create, read, update, and delete tasks.

```bash
# List tasks in a list
clickup-cli tasks list --list LIST_ID

# Filter by status or assignee
clickup-cli tasks list --list LIST_ID --status open
clickup-cli tasks list --list LIST_ID --assignee "John"

# Get a specific task
clickup-cli tasks get TASK_ID

# Create a task
clickup-cli tasks create LIST_ID "Fix login bug"

# Create with priority (1=urgent, 2=high, 3=normal, 4=low)
clickup-cli tasks create LIST_ID "Deploy v2" --priority 1

# Create with due date (unix ms)
clickup-cli tasks create LIST_ID "Write docs" --due 1700000000000

# Update a task
clickup-cli tasks update TASK_ID --status done
clickup-cli tasks update TASK_ID --name "New name" --priority 2

# Delete a task
clickup-cli tasks delete TASK_ID
```

### spaces

List spaces in your team.

```bash
# List all spaces
clickup-cli spaces list

# Output as JSON
clickup-cli spaces list --json
```

### lists

List ClickUp lists within spaces or folders.

```bash
# List by space (shows folders + folderless lists)
clickup-cli lists list --space SPACE_ID

# List by folder
clickup-cli lists list --folder FOLDER_ID

# Output as JSON
clickup-cli lists list --space SPACE_ID --json
```

### members

List team members.

```bash
# List all team members
clickup-cli members list

# Output as JSON
clickup-cli members list --json
```

### comments

Manage task comments.

```bash
# List comments on a task
clickup-cli comments list TASK_ID

# Add a comment to a task
clickup-cli comments add TASK_ID "Looks good, deploying now"

# Output as JSON
clickup-cli comments list TASK_ID --json
```

### time

Track time on tasks.

```bash
# Log time to a task (duration in milliseconds)
clickup-cli time log TASK_ID 3600000

# List time entries for a task
clickup-cli time list TASK_ID

# Output as JSON
clickup-cli time list TASK_ID --json
```

### version

Print version information.

```bash
clickup-cli version
```

## License

MIT

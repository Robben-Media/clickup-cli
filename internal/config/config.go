package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const AppName = "clickup-cli"

var ErrConfigDir = errors.New("config directory error")

// ConfigDir returns the platform-specific config directory.
// macOS: ~/Library/Application Support/{cli}/
// Linux: $XDG_CONFIG_HOME/{cli}/ (default: ~/.config/{cli}/)
// Windows: %APPDATA%\{cli}\
func ConfigDir() (string, error) {
	var baseDir string

	switch runtime.GOOS {
	case "darwin":
		homeDir, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("%w: get home directory: %w", ErrConfigDir, err)
		}

		baseDir = filepath.Join(homeDir, "Library", "Application Support", AppName)
	case "windows":
		appData := os.Getenv("APPDATA")
		if appData == "" {
			return "", fmt.Errorf("%w: APPDATA not set", ErrConfigDir)
		}

		baseDir = filepath.Join(appData, AppName)
	default: // Linux and other Unix-like systems
		configHome := os.Getenv("XDG_CONFIG_HOME")
		if configHome == "" {
			homeDir, err := os.UserHomeDir()
			if err != nil {
				return "", fmt.Errorf("%w: get home directory: %w", ErrConfigDir, err)
			}

			configHome = filepath.Join(homeDir, ".config")
		}

		baseDir = filepath.Join(configHome, AppName)
	}

	return baseDir, nil
}

// EnsureConfigDir creates the config directory if it doesn't exist.
func EnsureConfigDir() (string, error) {
	configDir, err := ConfigDir()
	if err != nil {
		return "", err
	}

	if err := os.MkdirAll(configDir, 0o700); err != nil {
		return "", fmt.Errorf("%w: create config directory: %w", ErrConfigDir, err)
	}

	return configDir, nil
}

// EnsureKeyringDir creates the keyring directory if it doesn't exist.
// This is used for the file-based keyring backend on headless systems.
func EnsureKeyringDir() (string, error) {
	configDir, err := ConfigDir()
	if err != nil {
		return "", err
	}

	keyringDir := filepath.Join(configDir, "keyring")

	if err := os.MkdirAll(keyringDir, 0o700); err != nil {
		return "", fmt.Errorf("%w: create keyring directory: %w", ErrConfigDir, err)
	}

	return keyringDir, nil
}

// ConfigPath returns the path to the config file.
func ConfigPath() (string, error) {
	configDir, err := ConfigDir()
	if err != nil {
		return "", err
	}

	return filepath.Join(configDir, "config.json"), nil
}

// NormalizeEnvVarName converts a CLI name to an environment variable name.
// Example: "clickup-cli" -> "CLICKUP_CLI"
func NormalizeEnvVarName(cliName string) string {
	return strings.ToUpper(strings.ReplaceAll(cliName, "-", "_"))
}

// configData is the structure of config.json.
type configData struct {
	TeamID         string `json:"team_id,omitempty"`
	WorkspaceID    string `json:"workspace_id,omitempty"`
	KeyringBackend string `json:"keyring_backend,omitempty"` // auto|keychain|file
}

// loadConfig reads config.json or returns an empty config when missing.
func loadConfig() (configData, error) {
	cfgPath, err := ConfigPath()
	if err != nil {
		return configData{}, err
	}

	data, err := os.ReadFile(cfgPath) //nolint:gosec // path is from ConfigPath(), not user input
	if err != nil {
		if os.IsNotExist(err) {
			return configData{}, nil
		}

		return configData{}, fmt.Errorf("read config file: %w", err)
	}

	var cfg configData
	if err := json.Unmarshal(data, &cfg); err != nil {
		return configData{}, fmt.Errorf("parse config file: %w", err)
	}

	return cfg, nil
}

// writeConfig writes config.json with mode 0600.
func writeConfig(cfg configData) error {
	if _, err := EnsureConfigDir(); err != nil {
		return err
	}

	cfgPath, err := ConfigPath()
	if err != nil {
		return err
	}

	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal config: %w", err)
	}

	if err := os.WriteFile(cfgPath, out, 0o600); err != nil {
		return fmt.Errorf("write config file: %w", err)
	}

	return nil
}

// GetTeamID reads the team ID from the config file.
func GetTeamID() (string, error) {
	cfg, err := loadConfig()
	if err != nil {
		return "", err
	}

	return cfg.TeamID, nil
}

// GetWorkspaceID reads the workspace ID from the config file.
func GetWorkspaceID() (string, error) {
	cfg, err := loadConfig()
	if err != nil {
		return "", err
	}

	return cfg.WorkspaceID, nil
}

// GetKeyringBackend reads the preferred keyring backend from config (auto|keychain|file).
func GetKeyringBackend() (string, error) {
	cfg, err := loadConfig()
	if err != nil {
		return "", err
	}

	return strings.TrimSpace(cfg.KeyringBackend), nil
}

// SetTeamID writes the team ID to the config file.
func SetTeamID(teamID string) error {
	cfg, err := loadConfig()
	if err != nil {
		return err
	}

	cfg.TeamID = teamID

	return writeConfig(cfg)
}

// SetWorkspaceID writes the workspace ID to the config file.
func SetWorkspaceID(workspaceID string) error {
	cfg, err := loadConfig()
	if err != nil {
		return err
	}

	cfg.WorkspaceID = workspaceID

	return writeConfig(cfg)
}

// SetKeyringBackend writes the keyring backend preference to the config file.
func SetKeyringBackend(backend string) error {
	cfg, err := loadConfig()
	if err != nil {
		return err
	}

	cfg.KeyringBackend = strings.TrimSpace(backend)

	return writeConfig(cfg)
}

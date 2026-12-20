package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const Version = "1.2.1"

type Config struct {
	FlareMailURL      string
	BridgeDomain      string
	BridgeSecret      string
	DataDir           string
	CacheMaxBytes     int64
	IMAPSAddr         string
	SMTPSAddr         string
	SubmissionAddr    string
	HTTPAddr          string
	HTTPSAddr         string
	NotifyEnabled     bool
	PollInterval      time.Duration
	TLSCertFile       string
	TLSKeyFile        string
	ACMEEmail         string
	AllowedDomains    []string
	AllowInsecureTest bool
}

func Load() (*Config, error) {
	cfg := &Config{
		FlareMailURL:   strings.TrimRight(strings.TrimSpace(os.Getenv("FLAREMAIL_URL")), "/"),
		BridgeDomain:   strings.ToLower(strings.TrimSpace(os.Getenv("BRIDGE_DOMAIN"))),
		BridgeSecret:   strings.TrimSpace(os.Getenv("BRIDGE_SECRET")),
		DataDir:        envOrDefault("BRIDGE_DATA_DIR", "/data"),
		IMAPSAddr:      envOrDefault("BRIDGE_IMAPS_ADDR", ":993"),
		SMTPSAddr:      envOrDefault("BRIDGE_SMTPS_ADDR", ":465"),
		SubmissionAddr: envOrDefault("BRIDGE_SUBMISSION_ADDR", ":587"),
		HTTPAddr:       envOrDefault("BRIDGE_HTTP_ADDR", ":80"),
		HTTPSAddr:      envOrDefault("BRIDGE_HTTPS_ADDR", ":443"),
		NotifyEnabled:  envBool("NOTIFY_ENABLED", true),
		TLSCertFile:    strings.TrimSpace(os.Getenv("TLS_CERT_FILE")),
		TLSKeyFile:     strings.TrimSpace(os.Getenv("TLS_KEY_FILE")),
		ACMEEmail:      strings.TrimSpace(os.Getenv("ACME_EMAIL")),
	}

	maxMB := envInt("BRIDGE_CACHE_MAX_MB", 512)
	if maxMB < 16 {
		maxMB = 16
	}
	cfg.CacheMaxBytes = int64(maxMB) * 1024 * 1024

	defaultPollSec := 300
	if !cfg.NotifyEnabled {
		defaultPollSec = 30
	}
	pollSec := envInt("BRIDGE_POLL_SECONDS", defaultPollSec)
	if pollSec < 10 {
		pollSec = 10
	}
	cfg.PollInterval = time.Duration(pollSec) * time.Second

	if rawDomains := strings.TrimSpace(os.Getenv("ALLOWED_EMAIL_DOMAINS")); rawDomains != "" {
		for _, part := range strings.Split(rawDomains, ",") {
			d := strings.ToLower(strings.TrimSpace(part))
			if d != "" {
				cfg.AllowedDomains = append(cfg.AllowedDomains, d)
			}
		}
	}

	if cfg.FlareMailURL == "" {
		return nil, fmt.Errorf("FLAREMAIL_URL is required")
	}
	if cfg.BridgeSecret == "" {
		return nil, fmt.Errorf("BRIDGE_SECRET is required")
	}
	if cfg.BridgeDomain == "" && (cfg.TLSCertFile == "" || cfg.TLSKeyFile == "") {
		return nil, fmt.Errorf("BRIDGE_DOMAIN is required when TLS_CERT_FILE/TLS_KEY_FILE are not provided")
	}
	return cfg, nil
}

func (c *Config) IsEmailDomainAllowed(email string) bool {
	if len(c.AllowedDomains) == 0 {
		return true
	}
	parts := strings.SplitN(strings.ToLower(strings.TrimSpace(email)), "@", 2)
	if len(parts) != 2 {
		return false
	}
	for _, allowed := range c.AllowedDomains {
		if parts[1] == allowed {
			return true
		}
	}
	return false
}

func envOrDefault(key, fallback string) string {
	if val := strings.TrimSpace(os.Getenv(key)); val != "" {
		return val
	}
	return fallback
}

func envInt(key string, fallback int) int {
	val := strings.TrimSpace(os.Getenv(key))
	if val == "" {
		return fallback
	}
	n, err := strconv.Atoi(val)
	if err != nil {
		return fallback
	}
	return n
}

func envBool(key string, fallback bool) bool {
	val := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if val == "" {
		return fallback
	}
	switch val {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}

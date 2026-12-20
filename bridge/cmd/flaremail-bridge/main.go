package main

import (
	"context"
	"crypto/tls"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/arctan303/flaremail/bridge/internal/cache"
	"github.com/arctan303/flaremail/bridge/internal/client"
	"github.com/arctan303/flaremail/bridge/internal/config"
	"github.com/arctan303/flaremail/bridge/internal/httpserver"
	"github.com/arctan303/flaremail/bridge/internal/imapserver"
	"github.com/arctan303/flaremail/bridge/internal/smtpserver"
	"github.com/arctan303/flaremail/bridge/internal/syncer"
	"golang.org/x/crypto/acme/autocert"
)

func buildTLS(cfg *config.Config) (*tls.Config, *autocert.Manager, error) {
	if cfg.TLSCertFile != "" && cfg.TLSKeyFile != "" {
		cert, err := tls.LoadX509KeyPair(cfg.TLSCertFile, cfg.TLSKeyFile)
		if err != nil {
			return nil, nil, err
		}
		return &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
		}, nil, nil
	}

	certDir := filepath.Join(cfg.DataDir, "certs")
	if err := os.MkdirAll(certDir, 0o700); err != nil {
		return nil, nil, err
	}
	mgr := &autocert.Manager{
		Prompt:     autocert.AcceptTOS,
		Cache:      autocert.DirCache(certDir),
		HostPolicy: autocert.HostWhitelist(cfg.BridgeDomain),
		Email:      cfg.ACMEEmail,
	}
	tlsCfg := mgr.TLSConfig()
	tlsCfg.MinVersion = tls.VersionTLS12
	defaultGetCert := tlsCfg.GetCertificate
	tlsCfg.GetCertificate = func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
		if hello.ServerName == "" {
			clone := *hello
			clone.ServerName = cfg.BridgeDomain
			return defaultGetCert(&clone)
		}
		return defaultGetCert(hello)
	}
	return tlsCfg, mgr, nil
}

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("[bridge] config error: %v", err)
	}

	tlsCfg, acmeMgr, err := buildTLS(cfg)
	if err != nil {
		log.Fatalf("[bridge] tls setup error: %v", err)
	}

	dbPath := filepath.Join(cfg.DataDir, "bridge.db")
	store, err := cache.Open(dbPath, cfg.CacheMaxBytes)
	if err != nil {
		log.Fatalf("[bridge] sqlite open error: %v", err)
	}
	defer store.Close()

	api := client.New(cfg.FlareMailURL, cfg.BridgeSecret)
	coord := syncer.New(api, store, cfg.PollInterval)
	coord.Start()
	defer coord.Stop()

	imapSrv := imapserver.NewServer(cfg, api, store, coord, tlsCfg)
	smtpImplicit := smtpserver.NewServer(cfg, api, coord, tlsCfg)
	smtpSubmit := smtpserver.NewServer(cfg, api, coord, tlsCfg)
	httpSrv := httpserver.New(cfg.BridgeSecret, coord)

	var acmeHTTP *http.Server
	if acmeMgr != nil && cfg.HTTPAddr != "" {
		acmeHTTP = &http.Server{
			Addr:              cfg.HTTPAddr,
			Handler:           acmeMgr.HTTPHandler(http.NotFoundHandler()),
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			log.Printf("[bridge] ACME HTTP-01 listening on %s", cfg.HTTPAddr)
			if err := acmeHTTP.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("[bridge] ACME HTTP server error: %v", err)
			}
		}()
	}

	var notifyHTTPS *http.Server
	if cfg.NotifyEnabled && cfg.HTTPSAddr != "" {
		notifyHTTPS = &http.Server{
			Addr:              cfg.HTTPSAddr,
			Handler:           httpSrv.Handler(),
			TLSConfig:         tlsCfg,
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			log.Printf("[bridge] HTTPS notify/health listening on %s", cfg.HTTPSAddr)
			if err := notifyHTTPS.ListenAndServeTLS("", ""); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("[bridge] HTTPS server error: %v", err)
			}
		}()
	}

	go func() {
		log.Printf("[bridge] IMAPS listening on %s", cfg.IMAPSAddr)
		if err := imapSrv.ListenAndServeTLS(cfg.IMAPSAddr); err != nil {
			log.Printf("[bridge] IMAPS server stopped: %v", err)
		}
	}()

	go func() {
		smtpImplicit.Addr = cfg.SMTPSAddr
		log.Printf("[bridge] SMTPS listening on %s", cfg.SMTPSAddr)
		if err := smtpImplicit.ListenAndServeTLS(); err != nil {
			log.Printf("[bridge] SMTPS server stopped: %v", err)
		}
	}()

	if cfg.SubmissionAddr != "" {
		go func() {
			smtpSubmit.Addr = cfg.SubmissionAddr
			log.Printf("[bridge] SMTP Submission (STARTTLS) listening on %s", cfg.SubmissionAddr)
			if err := smtpSubmit.ListenAndServe(); err != nil {
				log.Printf("[bridge] SMTP Submission server stopped: %v", err)
			}
		}()
	}

	log.Printf("[bridge] flaremail-bridge v%s started (upstream=%s domain=%s poll=%s)",
		config.Version, cfg.FlareMailURL, cfg.BridgeDomain, cfg.PollInterval)

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh
	log.Println("[bridge] shutting down...")

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = imapSrv.Close()
	_ = smtpImplicit.Shutdown(ctx)
	_ = smtpSubmit.Shutdown(ctx)
	if notifyHTTPS != nil {
		_ = notifyHTTPS.Shutdown(ctx)
	}
	if acmeHTTP != nil {
		_ = acmeHTTP.Shutdown(ctx)
	}
}

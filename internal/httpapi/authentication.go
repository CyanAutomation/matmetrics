package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/time/rate"
)

const (
	betterAuthJWKSRequestTimeout = 5 * time.Second
	betterAuthJWKSRefreshEvery   = 15 * time.Minute
	betterAuthJWKSMaxStale       = 24 * time.Hour
	betterAuthJWKSMaxBytes       = 256 * 1024
)

var (
	errAuthConfiguration           = errors.New("authentication is not configured")
	errAuthVerificationUnavailable = errors.New("authentication verification is temporarily unavailable")
)

// AuthenticatedPrincipal identifies an authenticated account without binding
// downstream code to the token provider used for this request.
type AuthenticatedPrincipal struct {
	Provider  string
	UserID    string
	AppUserID string
}

type principalContextKey struct{}

// AuthenticatedPrincipalFromContext returns the canonical principal attached by
// RequireAuthenticatedUser.
func AuthenticatedPrincipalFromContext(ctx context.Context) (AuthenticatedPrincipal, bool) {
	principal, ok := ctx.Value(principalContextKey{}).(AuthenticatedPrincipal)
	return principal, ok
}

// RequireAuthenticatedUser accepts Better Auth service JWTs and attaches a
// provider-neutral principal to the request context for authorization logic.
func RequireAuthenticatedUser(w http.ResponseWriter, r *http.Request) bool {
	token, ok := bearerToken(r)
	if !ok {
		WriteError(w, http.StatusUnauthorized, "Authentication required")
		return false
	}

	if os.Getenv("MATMETRICS_AUTH_TEST_MODE") == "true" && os.Getenv("NODE_ENV") == "test" {
		if token != "test-token" {
			WriteError(w, http.StatusUnauthorized, "Invalid test token")
			return false
		}
		attachPrincipal(r, AuthenticatedPrincipal{
			Provider:  "test",
			UserID:    "test-user",
			AppUserID: "test-user",
		})
		return true
	}

	algorithm, err := tokenAlgorithm(token)
	if err != nil {
		WriteError(w, http.StatusUnauthorized, "Invalid authentication token")
		return false
	}

	var principal AuthenticatedPrincipal
	if algorithm != jwt.SigningMethodEdDSA.Alg() {
		err = errors.New("unsupported signing algorithm")
		writeAuthFailure(w, err)
		return false
	}
	verifier, err := betterAuthVerifierFromEnv()
	if err == nil {
		principal, err = verifier.verify(r.Context(), token)
	}

	if err != nil {
		writeAuthFailure(w, err)
		return false
	}

	attachPrincipal(r, principal)
	return true
}

func attachPrincipal(r *http.Request, principal AuthenticatedPrincipal) {
	*r = *r.WithContext(context.WithValue(r.Context(), principalContextKey{}, principal))
}

func writeAuthFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errAuthConfiguration):
		WriteError(w, http.StatusInternalServerError, "Authentication is not configured")
	case errors.Is(err, errAuthVerificationUnavailable):
		WriteError(w, http.StatusServiceUnavailable, "Authentication service temporarily unavailable")
	default:
		WriteError(w, http.StatusUnauthorized, "Invalid authentication token")
	}
}

func bearerToken(r *http.Request) (string, bool) {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if header == "" {
		return "", false
	}

	parts := strings.SplitN(header, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}

	token := strings.TrimSpace(parts[1])
	if token == "" {
		return "", false
	}

	return token, true
}

func tokenAlgorithm(raw string) (string, error) {
	parsed, _, err := jwt.NewParser().ParseUnverified(raw, jwt.MapClaims{})
	if err != nil {
		return "", err
	}
	if parsed.Method == nil {
		return "", errors.New("token signing algorithm is missing")
	}
	return parsed.Method.Alg(), nil
}

type betterAuthConfig struct {
	PilotEnabled     bool
	JWKSURL          string
	Issuer           string
	Audience         string
	PilotJWKSURL     string
	PilotIssuer      string
	PilotCanonicalID string
}

type betterAuthTokenClaims struct {
	AppUserID string `json:"appUserId"`
	jwt.RegisteredClaims
}

type betterAuthVerifier struct {
	config       betterAuthConfig
	keyfunc      keyfunc.Keyfunc
	health       *jwksHealth
	pilotKeyfunc keyfunc.Keyfunc
	pilotHealth  *jwksHealth
}

type jwksHealth struct {
	mu          sync.RWMutex
	lastSuccess time.Time
	lastFailure time.Time
}

func (h *jwksHealth) markSuccess() {
	h.mu.Lock()
	h.lastSuccess = time.Now()
	h.mu.Unlock()
}

func (h *jwksHealth) markFailure() {
	h.mu.Lock()
	h.lastFailure = time.Now()
	h.mu.Unlock()
}

func (h *jwksHealth) unavailableAfterLastSuccess() bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.lastFailure.After(h.lastSuccess)
}

func (h *jwksHealth) staleBeyond(maxAge time.Duration) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.lastSuccess.IsZero() || time.Since(h.lastSuccess) > maxAge
}

var betterAuthVerifierCache struct {
	sync.Mutex
	config   betterAuthConfig
	verifier *betterAuthVerifier
	cancel   context.CancelFunc
}

func betterAuthVerifierFromEnv() (*betterAuthVerifier, error) {
	config, err := betterAuthConfigFromEnv()
	if err != nil {
		return nil, err
	}

	betterAuthVerifierCache.Lock()
	defer betterAuthVerifierCache.Unlock()
	if betterAuthVerifierCache.verifier != nil && betterAuthVerifierCache.config == config {
		return betterAuthVerifierCache.verifier, nil
	}
	if betterAuthVerifierCache.cancel != nil {
		betterAuthVerifierCache.cancel()
		betterAuthVerifierCache.cancel = nil
		betterAuthVerifierCache.verifier = nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	verifier, err := newBetterAuthVerifier(ctx, config, http.DefaultTransport)
	if err != nil {
		cancel()
		return nil, err
	}
	betterAuthVerifierCache.config = config
	betterAuthVerifierCache.verifier = verifier
	betterAuthVerifierCache.cancel = cancel
	return verifier, nil
}

func betterAuthConfigFromEnv() (betterAuthConfig, error) {
	config := betterAuthConfig{
		JWKSURL:  strings.TrimSpace(os.Getenv("MATMETRICS_AUTH_JWKS_URL")),
		Issuer:   strings.TrimSpace(os.Getenv("MATMETRICS_AUTH_ISSUER")),
		Audience: strings.TrimSpace(os.Getenv("MATMETRICS_AUTH_AUDIENCE")),
	}
	if config.JWKSURL == "" || config.Issuer == "" || config.Audience != "matmetrics-api" {
		return betterAuthConfig{}, errAuthConfiguration
	}
	if err := validateServiceURL(config.JWKSURL, true); err != nil {
		return betterAuthConfig{}, fmt.Errorf("%w: invalid Better Auth JWKS URL", errAuthConfiguration)
	}
	if err := validateServiceURL(config.Issuer, false); err != nil {
		return betterAuthConfig{}, fmt.Errorf("%w: invalid Better Auth issuer", errAuthConfiguration)
	}
	if !sameServiceOrigin(config.JWKSURL, config.Issuer) {
		return betterAuthConfig{}, fmt.Errorf("%w: Better Auth JWKS URL must share the issuer origin", errAuthConfiguration)
	}
	mode := strings.TrimSpace(os.Getenv("MATPORT_ONE_ACCOUNT_GATE_MODE"))
	if mode == "" {
		mode = "off"
	}
	if mode != "off" && mode != "pilot" && mode != "rollback" {
		return betterAuthConfig{}, fmt.Errorf("%w: invalid MatPort one-account gate mode", errAuthConfiguration)
	}
	if mode == "pilot" || mode == "rollback" {
		if strings.TrimSpace(os.Getenv("MATPORT_GATE_LEGACY_ISSUER")) != config.Issuer {
			return betterAuthConfig{}, fmt.Errorf("%w: MatPort legacy issuer does not match the Better Auth issuer", errAuthConfiguration)
		}
		config.PilotEnabled = true
		config.PilotJWKSURL = strings.TrimSpace(os.Getenv("MATPORT_AUTH_JWKS_URL"))
		config.PilotIssuer = strings.TrimSpace(os.Getenv("MATPORT_GATE_ISSUER"))
		config.PilotCanonicalID = strings.TrimSpace(os.Getenv("MATPORT_GATE_CANONICAL_ID"))
	}
	if err := validatePilotConfig(config); err != nil {
		return betterAuthConfig{}, err
	}
	return config, nil
}

func validatePilotConfig(config betterAuthConfig) error {
	if !config.PilotEnabled {
		return nil
	}
	if config.PilotJWKSURL == "" || config.PilotIssuer == "" || config.PilotCanonicalID == "" ||
		config.PilotIssuer == config.Issuer || config.Audience != "matmetrics-api" ||
		!validCanonicalID(config.PilotCanonicalID) {
		return fmt.Errorf("%w: invalid MatPort pilot issuer configuration", errAuthConfiguration)
	}
	if err := validatePilotIssuer(config.PilotIssuer); err != nil {
		return fmt.Errorf("%w: invalid MatPort pilot issuer", errAuthConfiguration)
	}
	if err := validateServiceURL(config.PilotJWKSURL, true); err != nil ||
		!sameServiceOrigin(config.PilotJWKSURL, config.PilotIssuer) {
		return fmt.Errorf("%w: MatPort JWKS URL must share the pilot issuer origin", errAuthConfiguration)
	}
	pilotURL, err := url.Parse(config.PilotJWKSURL)
	if err != nil || pilotURL.Path != "/api/auth/jwks" {
		return fmt.Errorf("%w: invalid MatPort JWKS endpoint", errAuthConfiguration)
	}
	return nil
}

func validCanonicalID(value string) bool {
	if value == "" || len(value) > 255 {
		return false
	}
	for _, char := range value {
		if !(char >= 'a' && char <= 'z') && !(char >= 'A' && char <= 'Z') &&
			!(char >= '0' && char <= '9') && char != '_' && char != '-' {
			return false
		}
	}
	return true
}

func validatePilotIssuer(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" ||
		parsed.Path != "" && parsed.Path != "/" || parsed.String() != raw {
		return errors.New("issuer is not an exact origin")
	}
	if parsed.Scheme == "https" {
		return nil
	}
	if parsed.Scheme != "http" || !isLoopbackHost(parsed.Hostname()) || !localAuthHTTPAllowed() {
		return errors.New("issuer must use HTTPS")
	}
	return nil
}

func localAuthHTTPAllowed() bool {
	return os.Getenv("NODE_ENV") == "test" || os.Getenv("MATMETRICS_E2E_ALLOW_LOCAL_AUTH_ISSUER") == "true"
}

func sameServiceOrigin(first, second string) bool {
	firstURL, firstErr := url.Parse(first)
	secondURL, secondErr := url.Parse(second)
	return firstErr == nil && secondErr == nil &&
		strings.EqualFold(firstURL.Scheme, secondURL.Scheme) &&
		strings.EqualFold(firstURL.Host, secondURL.Host)
}

func validateServiceURL(raw string, allowPath bool) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("URL is not a valid public service URL")
	}
	if !allowPath && parsed.Path != "" && parsed.Path != "/" {
		return errors.New("issuer must be an origin")
	}
	if parsed.Scheme == "https" {
		return nil
	}
	if parsed.Scheme != "http" || !isLoopbackHost(parsed.Hostname()) || !localAuthHTTPAllowed() {
		return errors.New("service URL must use HTTPS")
	}
	return nil
}

func isLoopbackHost(host string) bool {
	switch strings.ToLower(host) {
	case "localhost", "127.0.0.1", "::1":
		return true
	default:
		return false
	}
}

func newBetterAuthVerifier(ctx context.Context, config betterAuthConfig, transport http.RoundTripper) (*betterAuthVerifier, error) {
	if err := validatePilotConfig(config); err != nil {
		return nil, err
	}
	legacy, err := newIssuerVerifier(ctx, betterAuthConfig{
		JWKSURL: config.JWKSURL, Issuer: config.Issuer, Audience: config.Audience,
	}, transport)
	if err != nil {
		return nil, err
	}
	legacy.config = config
	if config.PilotEnabled {
		pilot, err := newIssuerVerifier(ctx, betterAuthConfig{
			JWKSURL: config.PilotJWKSURL, Issuer: config.PilotIssuer, Audience: config.Audience,
		}, transport)
		if err != nil {
			return nil, err
		}
		legacy.pilotKeyfunc = pilot.keyfunc
		legacy.pilotHealth = pilot.health
	}
	return legacy, nil
}

func newIssuerVerifier(ctx context.Context, config betterAuthConfig, transport http.RoundTripper) (*betterAuthVerifier, error) {
	if err := validateServiceURL(config.JWKSURL, true); err != nil {
		return nil, fmt.Errorf("%w: invalid Better Auth JWKS URL", errAuthConfiguration)
	}
	if config.Issuer == "" || config.Audience == "" {
		return nil, errAuthConfiguration
	}
	if err := validateServiceURL(config.Issuer, false); err != nil || !sameServiceOrigin(config.JWKSURL, config.Issuer) {
		return nil, fmt.Errorf("%w: Better Auth JWKS URL and issuer must share a valid origin", errAuthConfiguration)
	}
	parsedURL, err := url.Parse(config.JWKSURL)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid Better Auth JWKS URL", errAuthConfiguration)
	}
	if transport == nil {
		transport = http.DefaultTransport
	}
	health := &jwksHealth{}
	client := &http.Client{
		Transport: &boundedJWKSRoundTripper{base: transport, health: health},
		Timeout:   betterAuthJWKSRequestTimeout,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) >= 3 || request.URL.Scheme != parsedURL.Scheme || !strings.EqualFold(request.URL.Host, parsedURL.Host) {
				return errors.New("JWKS endpoint redirected outside its configured origin")
			}
			return nil
		},
	}
	noErrorOnFirstFailure := false
	keys, err := keyfunc.NewDefaultOverrideCtx(ctx, []string{config.JWKSURL}, keyfunc.Override{
		Client:                    client,
		HTTPTimeout:               betterAuthJWKSRequestTimeout,
		NoErrorReturnFirstHTTPReq: &noErrorOnFirstFailure,
		RefreshInterval:           betterAuthJWKSRefreshEvery,
		RefreshUnknownKID:         rate.NewLimiter(rate.Every(time.Minute), 1),
		RefreshErrorHandlerFunc: func(string) func(context.Context, error) {
			return func(ctx context.Context, err error) {
				health.markFailure()
				slog.Default().ErrorContext(ctx, "Better Auth JWKS refresh failed", "error_type", fmt.Sprintf("%T", err))
			}
		},
	})
	if err != nil {
		slog.Default().Error("Better Auth JWKS initialization failed", "error_type", fmt.Sprintf("%T", err))
		return nil, fmt.Errorf("%w: Better Auth signing keys could not be loaded", errAuthVerificationUnavailable)
	}
	return &betterAuthVerifier{config: config, keyfunc: keys, health: health}, nil
}

func (v *betterAuthVerifier) verify(ctx context.Context, raw string) (AuthenticatedPrincipal, error) {
	// The unverified issuer only chooses a key set from this closed server-side
	// pair list. jwt.WithIssuer and the selected JWKS verify it before trust.
	parsed, _, err := jwt.NewParser().ParseUnverified(raw, jwt.MapClaims{})
	if err != nil {
		return AuthenticatedPrincipal{}, err
	}
	claimsMap, ok := parsed.Claims.(jwt.MapClaims)
	issuer, issuerOK := claimsMap["iss"].(string)
	if !ok || !issuerOK {
		return AuthenticatedPrincipal{}, errors.New("Better Auth token issuer is invalid")
	}
	selectedConfig := betterAuthConfig{JWKSURL: v.config.JWKSURL, Issuer: v.config.Issuer, Audience: v.config.Audience}
	selectedKeyfunc := v.keyfunc
	selectedHealth := v.health
	canonicalID := ""
	if issuer == v.config.PilotIssuer && v.config.PilotEnabled {
		selectedConfig.JWKSURL = v.config.PilotJWKSURL
		selectedConfig.Issuer = v.config.PilotIssuer
		selectedKeyfunc = v.pilotKeyfunc
		selectedHealth = v.pilotHealth
		canonicalID = v.config.PilotCanonicalID
	} else if issuer != v.config.Issuer {
		return AuthenticatedPrincipal{}, errors.New("Better Auth token issuer is not trusted")
	}
	if selectedKeyfunc == nil || selectedHealth == nil {
		return AuthenticatedPrincipal{}, fmt.Errorf("%w: Better Auth signing keys are unavailable", errAuthVerificationUnavailable)
	}
	// keyfunc retains previously loaded keys when a scheduled refresh fails.
	// Keep those keys usable during a bounded outage, then fail closed instead
	// of accepting a signing key that may have been revoked indefinitely.
	if selectedHealth.staleBeyond(betterAuthJWKSMaxStale) {
		return AuthenticatedPrincipal{}, fmt.Errorf("%w: cached Better Auth signing keys are stale", errAuthVerificationUnavailable)
	}

	claims := &betterAuthTokenClaims{}
	verificationContext, cancel := context.WithTimeout(ctx, betterAuthJWKSRequestTimeout)
	defer cancel()
	token, err := jwt.ParseWithClaims(raw, claims, selectedKeyfunc.KeyfuncCtx(verificationContext),
		jwt.WithValidMethods([]string{jwt.SigningMethodEdDSA.Alg()}),
		jwt.WithIssuer(selectedConfig.Issuer),
		jwt.WithAudience(selectedConfig.Audience),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		if errors.Is(err, keyfunc.ErrKeyfunc) && selectedHealth.unavailableAfterLastSuccess() {
			return AuthenticatedPrincipal{}, fmt.Errorf("%w: Better Auth signing keys are unavailable", errAuthVerificationUnavailable)
		}
		return AuthenticatedPrincipal{}, err
	}
	if token == nil || !token.Valid || claims.Subject == "" || len(claims.Subject) > 128 || claims.AppUserID == "" || len(claims.AppUserID) > 128 || claims.Subject != claims.AppUserID ||
		len(claims.Audience) != 1 || claims.Audience[0] != selectedConfig.Audience ||
		(canonicalID != "" && (claims.Subject != canonicalID || claims.AppUserID != canonicalID)) {
		return AuthenticatedPrincipal{}, errors.New("Better Auth token canonical identity is invalid")
	}
	return AuthenticatedPrincipal{
		Provider:  "better-auth",
		UserID:    claims.Subject,
		AppUserID: claims.AppUserID,
	}, nil
}

type boundedJWKSRoundTripper struct {
	base   http.RoundTripper
	health *jwksHealth
}

func (t *boundedJWKSRoundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.Scheme != "https" && !(request.URL.Scheme == "http" && isLoopbackHost(request.URL.Hostname())) {
		t.health.markFailure()
		return nil, errors.New("JWKS request must use HTTPS")
	}
	response, err := t.base.RoundTrip(request)
	if err != nil {
		t.health.markFailure()
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		t.health.markFailure()
		return response, nil
	}
	response.Body = &boundedJWKSResponseBody{source: response.Body, health: t.health}
	return response, nil
}

type boundedJWKSResponseBody struct {
	source  io.ReadCloser
	health  *jwksHealth
	reader  *bytes.Reader
	loaded  bool
	loadErr error
}

func (b *boundedJWKSResponseBody) Read(p []byte) (int, error) {
	if !b.loaded {
		b.loaded = true
		payload, err := io.ReadAll(io.LimitReader(b.source, betterAuthJWKSMaxBytes+1))
		if err != nil {
			b.loadErr = err
			b.health.markFailure()
		} else if len(payload) > betterAuthJWKSMaxBytes {
			b.loadErr = errors.New("JWKS response exceeds size limit")
			b.health.markFailure()
		} else {
			b.reader = bytes.NewReader(payload)
			b.health.markSuccess()
		}
	}
	if b.loadErr != nil {
		return 0, b.loadErr
	}
	return b.reader.Read(p)
}

func (b *boundedJWKSResponseBody) Close() error {
	return b.source.Close()
}

func resetBetterAuthVerifierForTest() {
	betterAuthVerifierCache.Lock()
	defer betterAuthVerifierCache.Unlock()
	if betterAuthVerifierCache.cancel != nil {
		betterAuthVerifierCache.cancel()
	}
	betterAuthVerifierCache.config = betterAuthConfig{}
	betterAuthVerifierCache.verifier = nil
	betterAuthVerifierCache.cancel = nil
}

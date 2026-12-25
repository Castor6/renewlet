package main

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/pocketbase/pocketbase/core"
)

func TestAppAuthMiddlewareThrottlesLastSeenAt(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	registerRecordHooks(app)
	_, token := createRouteTestUser(t, app, "session-touch")

	session := reloadSessionForBearer(t, app, token)
	initialLastSeen := session.GetString("lastSeenAt")
	readFresh := serveTestRequest(t, app, http.MethodGet, "/api/app/settings", "", token)
	if readFresh.Code != http.StatusOK {
		t.Fatalf("expected settings read 200, got %d: %s", readFresh.Code, readFresh.Body.String())
	}
	if got := reloadSessionForBearer(t, app, token).GetString("lastSeenAt"); got != initialLastSeen {
		t.Fatalf("fresh session must not rewrite lastSeenAt, before=%q after=%q", initialLastSeen, got)
	}

	staleLastSeen := time.Now().UTC().Add(-auditTouchInterval - time.Minute).Format(time.RFC3339Nano)
	session = reloadSessionForBearer(t, app, token)
	session.Set("lastSeenAt", staleLastSeen)
	if err := app.Save(session); err != nil {
		t.Fatal(err)
	}
	readStale := serveTestRequest(t, app, http.MethodGet, "/api/app/settings", "", token)
	if readStale.Code != http.StatusOK {
		t.Fatalf("expected stale settings read 200, got %d: %s", readStale.Code, readStale.Body.String())
	}
	touchedLastSeen := reloadSessionForBearer(t, app, token).GetString("lastSeenAt")
	if touchedLastSeen == staleLastSeen {
		t.Fatalf("stale session should refresh lastSeenAt, still %q", touchedLastSeen)
	}
	if touchedAt, err := time.Parse(time.RFC3339Nano, touchedLastSeen); err != nil || !touchedAt.After(time.Now().UTC().Add(-time.Minute)) {
		t.Fatalf("expected refreshed lastSeenAt timestamp, got %q err=%v", touchedLastSeen, err)
	}

	session = reloadSessionForBearer(t, app, token)
	session.Set("lastSeenAt", "not-rfc3339")
	if err := app.Save(session); err != nil {
		t.Fatal(err)
	}
	readInvalid := serveTestRequest(t, app, http.MethodGet, "/api/app/settings", "", token)
	if readInvalid.Code != http.StatusOK {
		t.Fatalf("expected invalid timestamp settings read 200, got %d: %s", readInvalid.Code, readInvalid.Body.String())
	}
	invalidFixed := reloadSessionForBearer(t, app, token).GetString("lastSeenAt")
	if invalidFixed == "not-rfc3339" {
		t.Fatal("invalid lastSeenAt should be repaired on the next authenticated request")
	}
	if _, err := time.Parse(time.RFC3339Nano, invalidFixed); err != nil {
		t.Fatalf("expected repaired lastSeenAt to be RFC3339Nano, got %q: %v", invalidFixed, err)
	}
}

func TestAppAuthMiddlewareRejectsAuthorizationBearerSession(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	registerRecordHooks(app)
	user, productAuth := createRouteTestUser(t, app, "cookie-only")
	sessionToken, _ := routeTestProductSessionParts(t, productAuth)

	res := serveTestRequest(t, app, http.MethodGet, "/api/app/settings", "", "Bearer "+sessionToken)
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("expected Authorization bearer product session to be rejected, got %d: %s", res.Code, res.Body.String())
	}

	cookieRes := serveTestRequest(t, app, http.MethodGet, "/api/app/settings", "", productAuth)
	if cookieRes.Code != http.StatusOK {
		t.Fatalf("expected cookie product session for %s to be accepted, got %d: %s", user.Email(), cookieRes.Code, cookieRes.Body.String())
	}
}

func reloadSessionForBearer(t *testing.T, app core.App, token string) *core.Record {
	t.Helper()
	sessionToken, _ := routeTestProductSessionParts(t, token)
	_, session, err := appAuthRecordByToken(app, sessionToken)
	if err != nil {
		t.Fatal(err)
	}
	return session
}

func TestSessionSlidingExpiry(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	registerRecordHooks(app)
	_, auth := createRouteTestUser(t, app, "sliding")
	token, csrf := routeTestProductSessionParts(t, auth)
	session := reloadSessionForBearer(t, app, auth)
	const endpoint = "/api/app/auth/session/renew"
	headers := map[string]string{"X-Forwarded-Proto": "https"}
	original := session.GetString("expiresAt")
	fresh := serveTestRequestWithHeaders(t, app, http.MethodPost, endpoint, "", auth, headers)
	if fresh.Code != 200 || reloadSessionForBearer(t, app, auth).GetString("expiresAt") != original {
		t.Fatal("a fresh session must retain its original deadline")
	}

	now := time.Now().UTC()
	setAge := func(age time.Duration) string {
		t.Helper()
		old := now.Add(appSessionTTL - age).Format(time.RFC3339Nano)
		session.Set("expiresAt", old)
		if err := app.Save(session); err != nil {
			t.Fatal(err)
		}
		return old
	}
	before := setAge(24*time.Hour - time.Minute)
	early := serveTestRequest(t, app, http.MethodPost, endpoint, "", auth)
	if early.Code != 200 || decodeAPISuccessDataForTest[sessionResponse](t, early.Body.Bytes()).Session.ExpiresAt != before {
		t.Fatal("early renewal changed the deadline")
	}
	for _, cookie := range early.Result().Cookies() {
		if cookie.MaxAge > int((appSessionTTL - 24*time.Hour + time.Minute).Seconds()) {
			t.Fatal("early renewal must only set the remaining cookie lifetime")
		}
	}

	old := setAge(24 * time.Hour)
	for _, path := range []string{"/api/app/auth/session", "/api/app/settings"} {
		res := serveTestRequestWithHeaders(t, app, http.MethodGet, path, "", auth, map[string]string{appCSRFHeaderName: csrf})
		if res.Code != 200 || len(res.Result().Cookies()) != 0 || reloadSessionForBearer(t, app, auth).GetString("expiresAt") != old {
			t.Fatal("read-only checks cannot renew")
		}
	}

	for _, invalid := range []map[string]string{
		{"Cookie": appSessionCookieName + "=" + token},
		{"Cookie": appSessionCookieName + "=" + token, appCSRFHeaderName: "wrong"},
		{"Cookie": appSessionCookieName + "=" + token, appCSRFHeaderName: csrf, "Sec-Fetch-Site": "cross-site"},
	} {
		res := serveTestRequestWithHeaders(t, app, http.MethodPost, endpoint, "", "", invalid)
		if res.Code != 403 || len(res.Result().Cookies()) != 0 || reloadSessionForBearer(t, app, auth).GetString("expiresAt") != old {
			t.Fatal("renewal requires same origin and a valid CSRF header")
		}
	}
	res := serveTestRequestWithHeaders(t, app, http.MethodPost, endpoint, "", auth, headers)
	if res.Code != 200 || res.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected renewal response: %d: %s", res.Code, res.Body.String())
	}
	data := decodeAPISuccessDataForTest[sessionResponse](t, res.Body.Bytes())
	next := data.Session.ExpiresAt
	deadline, err := time.Parse(time.RFC3339Nano, next)
	if err != nil || deadline.Before(now.Add(30*24*time.Hour)) || deadline.After(time.Now().Add(30*24*time.Hour)) {
		t.Fatal("renewal must extend the session to 30 days from now")
	}
	if strings.Contains(res.Body.String(), token) || strings.Contains(res.Body.String(), csrf) {
		t.Fatal("session credentials must stay out of JSON")
	}
	if parseProductSessionAuthFromResponse(t, res.Result()) != auth {
		t.Fatal("renewal must preserve credentials for concurrent requests")
	}
	for _, cookie := range res.Result().Cookies() {
		if !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" ||
			cookie.MaxAge < int(appSessionTTL.Seconds())-1 || !cookie.Expires.Equal(deadline.Truncate(time.Second)) {
			t.Fatal("renewed cookie attributes do not match the session")
		}
	}

	// An older API read can finish its audit update after the renewal.
	session.Set("lastSeenAt", now.Add(-time.Hour).Format(time.RFC3339Nano))
	if err := touchAppSession(app, session, now); err != nil {
		t.Fatal(err)
	}
	if reloadSessionForBearer(t, app, auth).GetString("expiresAt") != next {
		t.Fatal("audit update overwrote the renewal")
	}
	// Retry after a lost response.
	replay := serveTestRequestWithHeaders(t, app, http.MethodPost, endpoint, "", auth, headers)
	if replay.Code != 200 || len(replay.Result().Cookies()) != 2 || decodeAPISuccessDataForTest[sessionResponse](t, replay.Body.Bytes()).Session.ExpiresAt != next {
		t.Fatal("retry must resynchronize cookies without extending the deadline again")
	}
}

func TestSessionRenewalRejectsInvalidSessions(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	registerRecordHooks(app)
	for _, scenario := range []string{"expired", "invalid", "revoked", "banned"} {
		t.Run(scenario, func(t *testing.T) {
			user, auth := createRouteTestUser(t, app, scenario)
			session := reloadSessionForBearer(t, app, auth)
			session.Set("expiresAt", time.Now().UTC().Add(time.Hour).Format(time.RFC3339Nano))
			switch scenario {
			case "expired":
				session.Set("expiresAt", time.Now().UTC().Add(-time.Second).Format(time.RFC3339Nano))
			case "invalid":
				session.Set("expiresAt", "not-a-date")
			case "banned":
				user.Set("banned", true)
				if err := app.Save(user); err != nil {
					t.Fatal(err)
				}
			}
			if scenario == "revoked" {
				if err := app.Delete(session); err != nil {
					t.Fatal(err)
				}
			} else if err := app.Save(session); err != nil {
				t.Fatal(err)
			}
			res := serveTestRequest(t, app, http.MethodPost, "/api/app/auth/session/renew", "", auth)
			if res.Code != 401 || len(res.Result().Cookies()) != 0 || !strings.Contains(res.Body.String(), "UNAUTHORIZED") {
				t.Fatalf("expected product 401 without cookies, got %d: %s", res.Code, res.Body.String())
			}
		})
	}
}

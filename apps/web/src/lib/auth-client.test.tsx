// auth-client 测试保护 Cloudflare session single-flight、本地缓存新鲜度和失效清理，避免会话风暴或旧 token 复活。
import { StrictMode, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSameProductSession, readProductSession, readProductSessionSnapshot, writeProductSession } from "@/services/product-session";
import { appQueryClient } from "@/lib/app-query-client";
import type { SessionData } from "./auth-client";
import { authClient, initializeProductSessionQuery } from "./auth-client";

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<FetchMock>(),
  loadPasswordReset: vi.fn(),
  authenticatePasskey: vi.fn(),
  cancelActivePasskeyCeremony: vi.fn(),
}));

vi.mock("@/services/runtime", () => ({
  renewletRuntime: "cloudflare",
  isCloudflareRuntime: true,
}));

vi.mock("@/services/password-reset-service", () => {
  mocks.loadPasswordReset();
  throw new Error("Cloudflare cannot load the PocketBase password reset adapter");
});

vi.mock("@/services/passkey-service", () => ({
  passkeyService: {
    authenticate: mocks.authenticatePasskey,
    cancelActiveCeremony: mocks.cancelActivePasskeyCeremony,
  },
}));

const day = 86_400_000;
const sessionFixture: SessionData = {
  type: "session",
  session: { expiresAt: new Date(Date.now() + 30 * day).toISOString() },
  user: {
    id: "user-1",
    email: "alice@example.com",
    name: "Alice",
    role: "admin",
    banned: false,
  },
};

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function createWrapper(queryClient = createTestQueryClient()) {
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }

  return Wrapper;
}

const applicationQueryDisposers = new Set<() => void>();

function SessionState() {
  const { data, isPending } = authClient.useSession();
  return <div role="status" aria-label="session state">{isPending ? "pending" : data?.user.id ?? "anonymous"}</div>;
}

function renderSessionApp() {
  const queryClient = createTestQueryClient();
  const disposeQuery = initializeProductSessionQuery(queryClient);
  applicationQueryDisposers.add(disposeQuery);

  const rendered = render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <SessionState />
      </QueryClientProvider>
    </StrictMode>,
  );

  return {
    ...rendered,
    disposeQuery() {
      applicationQueryDisposers.delete(disposeQuery);
      disposeQuery();
    },
  };
}

afterEach(() => {
  for (const dispose of applicationQueryDisposers) dispose();
  applicationQueryDisposers.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function sessionResponse(session: SessionData) {
  return new Response(JSON.stringify({ ok: true, data: session }), { status: 200 });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function useTwoSessions() {
  const first = authClient.useSession();
  const second = authClient.useSession();
  return { first, second };
}

describe("authClient.useSession", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", mocks.fetch);
    mocks.fetch.mockReset();
    mocks.loadPasswordReset.mockReset();
    mocks.authenticatePasskey.mockReset().mockResolvedValue({ status: "authenticated", session: sessionFixture });
    mocks.cancelActivePasskeyCeremony.mockReset();
    window.localStorage.clear();
    document.cookie = "renewlet_csrf=; Max-Age=0; path=/";
  });

  it("recovers from a missing cache using cookies and server validation", async () => {
    document.cookie = "renewlet_csrf=csrf-value; path=/";
    const deferred = createDeferred<Response>();
    mocks.fetch.mockReturnValueOnce(deferred.promise);
    renderSessionApp();
    expect(screen.getByRole("status")).toHaveTextContent("pending");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    const init = mocks.fetch.mock.calls[0]?.[1];
    expect(init).toMatchObject({ credentials: "include", cache: "no-store" });
    expect(new Headers(init?.headers).has("X-Renewlet-CSRF")).toBe(false);
    deferred.resolve(sessionResponse(sessionFixture));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("user-1"));
    expect(readProductSession()).toEqual(sessionFixture);
    expect(localStorage.getItem("renewlet_app_session")).not.toContain("csrf-value");
  });

  it("renews once on foreground activity after 24 hours without changing login identity", async () => {
    const now = Date.parse(sessionFixture.session.expiresAt) - 30 * day;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    document.cookie = "renewlet_csrf=csrf-value; path=/";
    writeProductSession(sessionFixture);
    const before = readProductSessionSnapshot();
    const later = { ...sessionFixture, session: { expiresAt: new Date(now + 31 * day).toISOString() } };
    const deferred = createDeferred<Response>();
    mocks.fetch.mockReturnValueOnce(deferred.promise);
    renderSessionApp();
    clock.mockReturnValue(now + day - 1);
    window.dispatchEvent(new Event("focus"));
    expect(mocks.fetch).not.toHaveBeenCalled();
    clock.mockReturnValue(now + day);
    window.dispatchEvent(new Event("wheel"));
    expect(mocks.fetch).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = mocks.fetch.mock.calls[0]!;
    expect(url).toBe("/api/app/auth/session/renew");
    expect(init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" });
    expect(new Headers(init?.headers).get("X-Renewlet-CSRF")).toBe("csrf-value");
    deferred.resolve(sessionResponse(later));
    await waitFor(() => expect(readProductSession()).toEqual(later));
    expect(isSameProductSession(before, readProductSessionSnapshot())).toBe(true);
    window.dispatchEvent(new Event("focus"));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    act(() => writeProductSession(later));
    expect(isSameProductSession(before, readProductSessionSnapshot())).toBe(false);
  });

  it("waits for visibility after a background restore and never renews on hidden activity", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const prior = { ...sessionFixture, session: { expiresAt: new Date(Date.now() + 27 * day).toISOString() } };
    writeProductSession(prior, { verifiedAt: Date.now() - 3 * day });
    mocks.fetch.mockResolvedValueOnce(sessionResponse(prior)).mockResolvedValueOnce(sessionResponse(sessionFixture));
    renderSessionApp();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("user-1"));
    window.dispatchEvent(new Event("focus"));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe("/api/app/auth/session");
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(readProductSession()).toEqual(sessionFixture));
    expect(mocks.fetch.mock.calls[1]?.[0]).toBe("/api/app/auth/session/renew");
  });

  it("retries a failed foreground renewal only on new activity after 30 seconds", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const prior = { ...sessionFixture, session: { expiresAt: new Date(now + 28 * day).toISOString() } };
    writeProductSession(prior);
    mocks.fetch.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(sessionResponse(sessionFixture));
    await act(async () => { renderSessionApp(); });
    expect(readProductSession()).toEqual(prior);
    expect(screen.getByRole("status")).toHaveTextContent("user-1");
    clock.mockReturnValue(now + 29_999);
    window.dispatchEvent(new Event("focus"));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 30_000);
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(readProductSession()).toEqual(sessionFixture));
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("aborts pending renewal when a different login arrives", async () => {
    const prior = { ...sessionFixture, session: { expiresAt: new Date(Date.now() + 28 * day).toISOString() } };
    writeProductSession(prior);
    const deferred = createDeferred<Response>();
    mocks.fetch.mockReturnValueOnce(deferred.promise);
    renderSessionApp();
    const next = { ...sessionFixture, user: { ...sessionFixture.user, id: "user-2" } };
    await act(async () => {
      writeProductSession(next);
      deferred.resolve(sessionResponse(sessionFixture));
    });
    expect(mocks.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(readProductSession()).toEqual(next);
  });

  it("checks expiry without renewing an idle tab, even across the browser timer limit", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    writeProductSession({ ...sessionFixture, session: { expiresAt: new Date(now + 30 * day).toISOString() } });
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHORIZED", message: "expired" } }, { status: 401 }));
    const dispose = initializeProductSessionQuery(createTestQueryClient());
    applicationQueryDisposers.add(dispose);
    await vi.advanceTimersByTimeAsync(30 * day - 1);
    expect(mocks.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe("/api/app/auth/session");
    expect(readProductSession()).toBeNull();
  });

  it("honors a server revocation during renewal", async () => {
    writeProductSession({ ...sessionFixture, session: { expiresAt: new Date(Date.now() + 28 * day).toISOString() } });
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHORIZED", message: "revoked" } }, { status: 401 }));
    renderSessionApp();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("anonymous"));
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe("/api/app/auth/session/renew");
    expect(readProductSession()).toBeNull();
  });

  it("validates a cached but expired session without attempting renewal", async () => {
    const stale = { ...sessionFixture, session: { expiresAt: new Date(Date.now() - 10_000).toISOString() } };
    writeProductSession(stale);
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHORIZED", message: "expired" } }, { status: 401 }));
    renderSessionApp();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("anonymous"));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe("/api/app/auth/session");
  });

  it.each(["network", "503", "proxy 401", "invalid JSON"])("preserves the cache on %s and supports retry", async (failure) => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    const before = readProductSessionSnapshot();
    mocks.fetch.mockImplementation(async () => {
      if (failure === "network") throw new TypeError("Failed to fetch");
      return new Response("unavailable", { status: failure === "503" ? 503 : failure === "proxy 401" ? 401 : 200 });
    });
    const { result } = renderHook(() => authClient.useSession(), { wrapper: createWrapper() });
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.retrySession).toBeDefined(), { timeout: 3000 });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBeNull();
    expect(readProductSessionSnapshot()).toEqual(before);
    mocks.fetch.mockResolvedValueOnce(sessionResponse(sessionFixture));
    act(() => result.current.retrySession?.());
    await waitFor(() => expect(result.current.data).toEqual(sessionFixture));
    expect(result.current.retrySession).toBeUndefined();
  });

  it("drops an expired session only on a confirmed product 401", async () => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: { code: "UNAUTHORIZED", message: "expired" } }, { status: 401 }));
    renderSessionApp();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("anonymous"));
    expect(readProductSession()).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("ignores a late 401 after another tab renewed the session", async () => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    const deferred = createDeferred<Response>();
    mocks.fetch.mockReturnValueOnce(deferred.promise);
    renderSessionApp();
    const later = { ...sessionFixture, session: { expiresAt: new Date(Date.now() + 31 * day).toISOString() } };
    await act(async () => {
      localStorage.setItem("renewlet_app_session", JSON.stringify({ version: 1, value: later, verifiedAt: Date.now() }));
      window.dispatchEvent(new StorageEvent("storage", { key: "renewlet_app_session" }));
      deferred.resolve(Response.json({ error: { code: "UNAUTHORIZED", message: "expired" } }, { status: 401 }));
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("user-1"));
    expect(readProductSession()).toEqual(later);
  });

  it("blocks a late cookie restore and subsequent reload after offline logout", async () => {
    document.cookie = "renewlet_csrf=csrf-value; path=/";
    const deferred = createDeferred<Response>();
    mocks.fetch.mockReturnValueOnce(deferred.promise).mockRejectedValueOnce(new Error("offline"));
    const first = renderSessionApp();
    await act(async () => {
      await expect(authClient.signOut()).rejects.toThrow("offline");
      deferred.resolve(sessionResponse(sessionFixture));
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("anonymous"));
    first.unmount();
    first.disposeQuery();
    renderSessionApp();
    expect(screen.getByRole("status")).toHaveTextContent("anonymous");
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(readProductSession()).toBeNull();
  });

  it("rejects native password reset without loading the Docker adapter", async () => {
    await expect(authClient.requestPasswordReset("alice@example.com")).rejects.toThrow("Email password reset is not enabled");
    await expect(authClient.confirmPasswordReset("reset-token", "new-password")).rejects.toThrow("Email password reset is not enabled");
    expect(mocks.loadPasswordReset).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("deduplicates simultaneous Cloudflare session validation across consumers", async () => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    const deferred = createDeferred<Response>();
    mocks.fetch.mockImplementation(() => deferred.promise);

    const { result } = renderHook(() => useTwoSessions(), { wrapper: createWrapper() });

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    deferred.resolve(sessionResponse(sessionFixture));

    await waitFor(() => {
      expect(result.current.first.isPending).toBe(false);
      expect(result.current.second.isPending).toBe(false);
    });

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    const [input, init] = mocks.fetch.mock.calls[0]!;
    const headers = init?.headers;
    expect(input).toBe("/api/app/auth/session");
    expect(init?.credentials).toBe("include");
    expect(headers).toBeInstanceOf(Headers);
    expect((headers as Headers).get("authorization")).toBeNull();
    expect(result.current.first.data?.user.email).toBe("alice@example.com");
    expect(result.current.second.data?.user.email).toBe("alice@example.com");
  });

  it("keeps a verified Cloudflare session fresh across route remounts and page reloads", async () => {
    act(() => writeProductSession(sessionFixture));
    mocks.fetch.mockImplementation(() => Promise.resolve(sessionResponse(sessionFixture)));

    const firstRender = renderHook(() => authClient.useSession(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(firstRender.result.current.isPending).toBe(false);
    });
    expect(mocks.fetch).not.toHaveBeenCalled();

    firstRender.unmount();
    const secondRender = renderHook(() => authClient.useSession(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(secondRender.result.current.isPending).toBe(false);
    });
    expect(secondRender.result.current.data?.session.expiresAt).toBe(sessionFixture.session.expiresAt);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("hydrates a login event into existing consumers without validating session again", async () => {
    renderSessionApp();

    expect(screen.getByRole("status", { name: "session state" })).toHaveTextContent("anonymous");

    act(() => writeProductSession(sessionFixture));

    await waitFor(() => {
      expect(screen.getByRole("status", { name: "session state" })).toHaveTextContent("user-1");
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("stores the product session after passkey sign-in succeeds", async () => {
    const result = await authClient.signIn.passkey();

    expect(result).toMatchObject({ error: null, cancelled: false, data: { type: "session", session: { expiresAt: sessionFixture.session.expiresAt } } });
    expect(mocks.authenticatePasskey).toHaveBeenCalledTimes(1);
    expect(readProductSession()?.session.expiresAt).toBe(sessionFixture.session.expiresAt);
  });

  it("does not persist a session when passkey sign-in is cancelled", async () => {
    mocks.authenticatePasskey.mockResolvedValueOnce({ status: "cancelled" });

    const result = await authClient.signIn.passkey();

    expect(result).toEqual({ data: null, error: null, cancelled: true });
    expect(readProductSession()).toBeNull();
  });

  it("returns real passkey sign-in errors without persisting a session", async () => {
    const error = new Error("RP ID mismatch");
    mocks.authenticatePasskey.mockRejectedValueOnce(error);

    const result = await authClient.signIn.passkey();

    expect(result).toEqual({ data: null, error, cancelled: false });
    expect(readProductSession()).toBeNull();
  });

  it("allows stale conditional passkey sessions to be ignored before persistence", async () => {
    const result = await authClient.signIn.passkey({
      useBrowserAutofill: true,
      shouldPersistSession: () => false,
    });

    expect(result).toMatchObject({ error: null, cancelled: false, data: { type: "session", session: { expiresAt: sessionFixture.session.expiresAt } } });
    expect(mocks.authenticatePasskey).toHaveBeenCalledWith({ useBrowserAutofill: true });
    expect(readProductSession()).toBeNull();
  });

  it("delegates browser WebAuthn ceremony cancellation to the passkey service", () => {
    authClient.cancelPasskeyCeremony();

    expect(mocks.cancelActivePasskeyCeremony).toHaveBeenCalledTimes(1);
    expect(readProductSession()).toBeNull();
  });

  it("cancels in-flight queries before revoking the session on sign out", async () => {
    const cancelQueries = vi.spyOn(appQueryClient, "cancelQueries").mockResolvedValue();
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ ok: true, data: null }), { status: 200 }));
    writeProductSession(sessionFixture);

    await authClient.signOut();

    expect(cancelQueries).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith("/api/app/auth/logout", expect.objectContaining({ method: "POST" }));
    expect(readProductSession()).toBeNull();
    cancelQueries.mockRestore();
  });

  it("allows stale MFA verification sessions to be ignored before persistence", async () => {
    mocks.fetch.mockResolvedValueOnce(sessionResponse(sessionFixture));

    const result = await authClient.verifyMfa(
      { method: "totp", ticketId: "ticket-1", code: "123456" },
      { shouldPersistSession: () => false },
    );

    expect(result).toMatchObject({ error: null, data: { type: "session", session: { expiresAt: sessionFixture.session.expiresAt } } });
    expect(mocks.fetch).toHaveBeenCalledWith("/api/app/auth/mfa/verify", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ method: "totp", ticketId: "ticket-1", code: "123456" }),
    }));
    expect(readProductSession()).toBeNull();
  });

  it("keeps one stale validation request across StrictMode remounts", async () => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    const deferred = createDeferred<Response>();
    let requestSignal: AbortSignal | undefined;
    mocks.fetch.mockImplementation((_input, init) => {
      requestSignal = init?.signal ?? undefined;
      return deferred.promise;
    });

    renderSessionApp();

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(requestSignal?.aborted).toBe(false);
    expect(screen.getByRole("status", { name: "session state" })).toHaveTextContent("pending");
    deferred.resolve(sessionResponse(sessionFixture));

    await waitFor(() => {
      expect(screen.getByRole("status", { name: "session state" })).toHaveTextContent("user-1");
    });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("only aborts stale validation when the application query owner is disposed", () => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    let requestSignal: AbortSignal | undefined;
    mocks.fetch.mockImplementation((_input, init) => {
      requestSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        requestSignal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, { once: true });
      });
    });

    const rendered = renderSessionApp();
    expect(requestSignal?.aborted).toBe(false);
    rendered.unmount();

    expect(requestSignal?.aborted).toBe(false);
    rendered.disposeQuery();
    expect(requestSignal?.aborted).toBe(true);
    expect(readProductSession()?.user.id).toBe("user-1");
  });

  it("does not let a late validation response overwrite a newer login", async () => {
    writeProductSession(sessionFixture, { verifiedAt: Date.now() - 120_000 });
    const deferred = createDeferred<Response>();
    mocks.fetch.mockImplementation(() => deferred.promise);
    const nextSession: SessionData = {
      ...sessionFixture,
      session: { expiresAt: "2026-08-03T00:00:00.000Z" },
      user: { ...sessionFixture.user, id: "user-2", email: "bob@example.com" },
    };
    renderSessionApp();

    act(() => writeProductSession(nextSession));
    deferred.resolve(sessionResponse(sessionFixture));

    await waitFor(() => {
      expect(screen.getByRole("status", { name: "session state" })).toHaveTextContent("user-2");
    });
    expect(readProductSession()?.user.id).toBe("user-2");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
});

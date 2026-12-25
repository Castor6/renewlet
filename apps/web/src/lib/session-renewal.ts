import type { QueryObserver } from "@tanstack/react-query";
import { sessionResponseSchema, type SessionResponse } from "@renewlet/shared/schemas/auth";
import { apiFetch } from "@/lib/api-client";
import {
  isSameProductSession,
  readProductSessionSnapshot,
  writeProductSession,
  type ProductSessionSnapshot,
} from "@/services/product-session";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * DAY_MS;
const RENEW_INTERVAL_MS = DAY_MS;
const RETRY_DELAY_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

// One owner per document. The server independently checks both expiry and the
// minimum interval, including when multiple foreground tabs race to renew.
export function observeSessionActivity(
  observer: Pick<QueryObserver<SessionResponse | null>, "subscribe" | "getCurrentResult" | "refetch">,
) {
  let pending: { snapshot: ProductSessionSnapshot; controller: AbortController } | undefined;
  let retryAt = 0;
  let requested = !document.hidden;
  let expiryTimer: number | undefined;
  let deadline = 0;

  async function renew(snapshot: ProductSessionSnapshot) {
    const controller = new AbortController();
    pending = { snapshot, controller };
    try {
      const next = await apiFetch("/api/app/auth/session/renew", sessionResponseSchema, {
        method: "POST",
        cache: "no-store",
        signal: controller.signal,
      });
      const current = readProductSessionSnapshot();
      if (
        controller.signal.aborted ||
        !isSameProductSession(snapshot, current) ||
        current?.expiresAt !== snapshot.expiresAt ||
        next.user.id !== snapshot.userId
      ) return;
      // Also throttle successful no-ops when the client clock is ahead of the server.
      retryAt = Date.now() + RETRY_DELAY_MS;
      writeProductSession(next, { refresh: true });
    } catch {
      // The API client handles confirmed 401s against the original snapshot.
      // Transport errors leave the current login usable until the next interaction.
      if (!controller.signal.aborted) retryAt = Date.now() + RETRY_DELAY_MS;
    } finally {
      if (pending?.controller === controller) pending = undefined;
    }
  }

  function checkActivity() {
    if (document.hidden || !requested || pending || !deadline) return;
    const state = observer.getCurrentResult();
    if (state.isFetching || !state.isSuccess) return;
    requested = false;
    const now = Date.now();
    if (now < retryAt || now >= deadline || now < deadline - SESSION_TTL_MS + RENEW_INTERVAL_MS) return;
    const snapshot = readProductSessionSnapshot();
    if (snapshot && snapshot.expiresAt === state.data?.session.expiresAt && snapshot.userId === state.data.user.id) {
      void renew(snapshot);
    }
  }

  function resume() {
    requested = !document.hidden;
    checkActivity();
  }

  function interact(event: Event) {
    if (event.isTrusted) resume();
  }

  // A timeout only rechecks validity. It must never renew an unattended tab.
  function scheduleExpiryCheck() {
    window.clearTimeout(expiryTimer);
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    expiryTimer = window.setTimeout(() => {
      if (Date.now() < deadline) scheduleExpiryCheck();
      else void observer.refetch({ cancelRefetch: false });
    }, Math.min(remaining, MAX_TIMER_DELAY_MS));
  }

  function sync() {
    const { data } = observer.getCurrentResult();
    if (pending && !isSameProductSession(pending.snapshot, readProductSessionSnapshot())) {
      pending.controller.abort();
      pending = undefined;
    }
    const next = data ? Date.parse(data.session.expiresAt) : 0;
    if (deadline !== next) {
      deadline = next;
      retryAt = 0;
      scheduleExpiryCheck();
    }
    checkActivity();
  }

  const unsubscribe = observer.subscribe(sync);
  sync();
  const inputs = ["pointerdown", "keydown", "wheel"];
  const resumes = ["focus", "pageshow", "online"];
  for (const type of inputs) window.addEventListener(type, interact, { capture: true, passive: true });
  for (const type of resumes) window.addEventListener(type, resume);
  document.addEventListener("visibilitychange", resume);
  return () => {
    unsubscribe();
    pending?.controller.abort();
    window.clearTimeout(expiryTimer);
    for (const type of inputs) window.removeEventListener(type, interact, true);
    for (const type of resumes) window.removeEventListener(type, resume);
    document.removeEventListener("visibilitychange", resume);
  };
}

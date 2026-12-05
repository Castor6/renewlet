// Guards public app status schema boundaries so server secrets never leak to unauthenticated clients.
import { describe, expect, it } from "vitest";
import { appStatusResponseSchema } from "./app";

const success = <T>(data: T) => ({ ok: true, data });

describe("app schemas", () => {
  it("accepts app status Turnstile public config without secret metadata", () => {
    const parsed = appStatusResponseSchema.parse(success({
      setupRequired: false,
      setupEnabled: true,
      demoMode: false,
      turnstile: { enabled: true, siteKey: "site-key" },
    })).data;

    expect(parsed.turnstile).toEqual({ enabled: true, siteKey: "site-key" });
    expect(appStatusResponseSchema.safeParse(success({
      setupRequired: false,
      setupEnabled: true,
      demoMode: false,
      turnstile: { enabled: true, siteKey: "site-key", secretConfigured: true },
    })).success).toBe(false);
  });
});

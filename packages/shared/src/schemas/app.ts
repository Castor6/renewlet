import { z } from "zod";
import { okResponseSchema } from "./common";
import { apiSuccessResponseSchema } from "./api";

/** Minimal liveness response shared by Docker healthcheck and frontend probes. */
export const healthPayloadSchema = z.object({
  time: z.string().min(1),
}).strict();
export const healthResponseSchema = apiSuccessResponseSchema(healthPayloadSchema);

export const turnstilePublicConfigSchema = z.object({
  enabled: z.boolean(),
  siteKey: z.string(),
}).strict();

/**
 * Unauthenticated application capability status.
 *
 * Only public siteKey metadata is allowed here; secrets stay server-side.
 */
export const appStatusPayloadSchema = z.object({
  setupRequired: z.boolean(),
  setupEnabled: z.boolean(),
  demoMode: z.boolean(),
  turnstile: turnstilePublicConfigSchema,
}).strict();
export const appStatusResponseSchema = apiSuccessResponseSchema(appStatusPayloadSchema);

export const loginOptionsPayloadSchema = appStatusPayloadSchema.extend({ passwordReset: z.boolean(), oidc: z.boolean() });
export const loginOptionsSchema = apiSuccessResponseSchema(loginOptionsPayloadSchema);
export type LoginOptions = z.infer<typeof loginOptionsPayloadSchema>;

export const setupStatusPayloadSchema = appStatusPayloadSchema.pick({
  setupRequired: true,
  setupEnabled: true,
}).strict();
export const setupStatusResponseSchema = apiSuccessResponseSchema(setupStatusPayloadSchema);

export const setupCreateResponseSchema = okResponseSchema;

export const passwordResetStatusPayloadSchema = z.object({
  enabled: z.boolean(),
}).strict();
export const passwordResetStatusResponseSchema = apiSuccessResponseSchema(passwordResetStatusPayloadSchema);

export type AppStatusResponse = z.infer<typeof appStatusPayloadSchema>;
export type SetupStatusResponse = z.infer<typeof setupStatusPayloadSchema>;
export type PasswordResetStatusResponse = z.infer<typeof passwordResetStatusPayloadSchema>;

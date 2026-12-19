import { z } from "zod";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_REQUIREMENTS_TEXT,
  isStrongPassword,
} from "@/lib/auth/password-policy";
import { LOG_LEVELS, SEVERITIES, type Severity } from "@/lib/types";

export const incidentIdSchema = z.string().min(1).max(64);

export const uploadedLogLineSchema = z.object({
  timestamp: z.string().datetime(),
  service: z.string().min(1).max(128),
  level: z.enum(LOG_LEVELS),
  message: z.string().min(1).max(2000),
});

export const uploadedMetricLineSchema = z.object({
  timestamp: z.string().datetime(),
  service: z.string().min(1).max(128),
  metric: z.string().min(1).max(128),
  value: z.number(),
});

export const uploadTitleSchema = z.string().min(1).max(200);
export const uploadSeveritySchema = z.enum(SEVERITIES).default("sev3");

// Minimal structural validation for telemetry payloads uploaded alongside a
// log file. The parsers under lib/telemetry own the deeper normalization.
export const otelTraceExportSchema = z.object({
  resourceSpans: z.array(z.unknown()),
});

export const prometheusQueryResponseSchema = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.string().optional(),
    result: z.array(z.unknown()),
  }),
});

export const lokiQueryRangeResponseSchema = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.string().optional(),
    result: z.array(z.unknown()),
  }),
});

export const feedbackRequestSchema = z.object({
  incidentId: incidentIdSchema.nullable().optional().default(null),
  message: z.string().min(1).max(2000),
  rating: z.number().int().min(1).max(5).nullable().optional().default(null),
});

export const signupPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, PASSWORD_REQUIREMENTS_TEXT)
  .max(PASSWORD_MAX_LENGTH, PASSWORD_REQUIREMENTS_TEXT)
  .refine(isStrongPassword, { message: PASSWORD_REQUIREMENTS_TEXT });

export const authCredentialsSchema = z.object({
  email: z.string().email(),
  password: signupPasswordSchema,
});

// Login intentionally doesn't reuse authCredentialsSchema's min(8): a
// wrong/short password at login time should surface as the provider's
// "Invalid login credentials" (401), not a validation error (400) --
// enforcing password-strength policy belongs to signup only.
export const authLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});

const alertSeverityInputSchema = z.enum([
  "sev1",
  "sev2",
  "sev3",
  "sev4",
  "critical",
  "error",
  "warning",
  "warn",
  "info",
]);

function normalizeAlertSeverity(value: z.infer<typeof alertSeverityInputSchema>): Severity {
  if (value === "sev1" || value === "sev2" || value === "sev3" || value === "sev4") return value;
  if (value === "critical") return "sev1";
  if (value === "error") return "sev2";
  if (value === "warning" || value === "warn") return "sev3";
  return "sev4";
}

function describeDetails(details: unknown): string | undefined {
  if (typeof details === "string") return details;
  if (details && typeof details === "object") {
    const record = details as Record<string, unknown>;
    const description = record.description ?? record.summary ?? record.message;
    if (typeof description === "string" && description.trim().length > 0) return description;
    try {
      return JSON.stringify(details);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const normalizedAlertSchema = z.object({
  service: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(500),
  alert: z.string().trim().min(1).max(500),
  severity: z.enum(SEVERITIES),
  description: z.string().max(4000).optional(),
  timestamp: z.string().datetime().optional(),
});

export type AlertWebhookPayload = z.infer<typeof normalizedAlertSchema>;

// Flat Slack-style payload: { service, alert | title, severity, description?, timestamp? }
const flatAlertWebhookSchema = z
  .object({
    service: z.string().trim().min(1).max(128),
    alert: z.string().trim().min(1).max(500).optional(),
    title: z.string().trim().min(1).max(500).optional(),
    severity: alertSeverityInputSchema,
    description: z.string().max(4000).optional(),
    timestamp: z.string().datetime().optional(),
  })
  .refine((data) => Boolean(data.alert || data.title), { message: "Either alert or title is required" })
  .transform((data) => {
    const alert = (data.alert ?? data.title)!;
    return {
      service: data.service,
      alert,
      title: data.title ?? alert,
      severity: normalizeAlertSeverity(data.severity),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.timestamp !== undefined ? { timestamp: data.timestamp } : {}),
    };
  });

const pagerDutyMessageSchema = z.object({
  event_action: z.string().optional(),
  payload: z.object({
    summary: z.string().trim().min(1).max(500),
    source: z.string().trim().min(1).max(128),
    severity: alertSeverityInputSchema,
    timestamp: z.string().datetime().optional(),
    details: z.unknown().optional(),
    custom_details: z.unknown().optional(),
  }),
});

// PagerDuty-style envelope: { messages: [{ event_action?, payload: {...} }] }
const pagerDutyAlertWebhookSchema = z
  .object({ messages: z.array(pagerDutyMessageSchema).min(1).max(10) })
  .transform((data) => {
    const message = data.messages[0]!;
    const payload = message.payload;
    const description = describeDetails(payload.custom_details) ?? describeDetails(payload.details);
    return {
      service: payload.source,
      alert: payload.summary,
      title: payload.summary,
      severity: normalizeAlertSeverity(payload.severity),
      ...(description !== undefined ? { description: description.slice(0, 4000) } : {}),
      ...(payload.timestamp !== undefined ? { timestamp: payload.timestamp } : {}),
    };
  });

export const alertWebhookPayloadSchema = z.union([pagerDutyAlertWebhookSchema, flatAlertWebhookSchema]);

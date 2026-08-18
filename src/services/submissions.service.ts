import crypto from 'crypto';
import { config } from '../config';
import { enrichWithGeo, isPrivateIp } from '../enrichment/geo';
import { sideEffectQueue } from '../jobs/sideEffectQueue';
import { ApiError } from '../middleware/errors';
import { rateLimiter } from '../middleware/rateLimit';
import { submissionsRepository } from '../repositories/submissions.repository';
import { evaluateSpam } from '../security/spam';
import { Submission, Widget } from '../types/models';
import { FieldIssue, SubmissionEnvelope } from '../validation/schemas';

export interface SubmissionContext {
  ip: string;
  userAgent: string | null;
  origin: string | null;
}

export interface SubmissionOutcome {
  status: 'stored' | 'duplicate' | 'dropped_spam';
  submission: Submission | null;
  message: string;
}

const newSubmissionId = (): string => `sub_${crypto.randomBytes(8).toString('hex')}`;

/**
 * Fallback idempotency key. When the client does not send one, identical content
 * from the same visitor inside the same minute is treated as one retry rather
 * than two leads — the double-click case.
 */
const deriveIdempotencyKey = (
  widgetId: string,
  data: Record<string, string>,
  ip: string
): string => {
  const minuteBucket = Math.floor(Date.now() / 60_000);
  return crypto
    .createHash('sha256')
    .update(`${widgetId}|${ip}|${minuteBucket}|${JSON.stringify(data)}`)
    .digest('hex');
};

/**
 * Field-level validation against the widget's own schema. The zod envelope
 * proved the request is well-formed; this proves it matches *this* widget.
 */
export const validateAgainstWidget = (
  widget: Widget,
  data: Record<string, string>
): FieldIssue[] => {
  const issues: FieldIssue[] = [];
  const known = new Set(widget.fields.map((f) => f.name));

  for (const key of Object.keys(data)) {
    if (!known.has(key)) issues.push({ field: key, message: 'unknown field for this widget' });
  }

  for (const field of widget.fields) {
    const raw = data[field.name];
    const value = typeof raw === 'string' ? raw.trim() : '';

    if (!value) {
      if (field.required) issues.push({ field: field.name, message: 'is required' });
      continue;
    }
    if (value.length > field.maxLength) {
      issues.push({ field: field.name, message: `exceeds max length of ${field.maxLength}` });
    }
    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) {
      issues.push({ field: field.name, message: 'must be a valid email address' });
    }
    if (field.type === 'tel' && !/^[+0-9 ()-]{6,20}$/.test(value)) {
      issues.push({ field: field.name, message: 'must be a valid phone number' });
    }
  }

  return issues;
};

export const submissionsService = {
  /**
   * The hardened path, in the order the brief demands:
   * validate -> rate limit -> spam -> enrich (never fatal) -> store -> side
   * effect off the request path.
   */
  async accept(
    widget: Widget,
    envelope: SubmissionEnvelope,
    rawBody: Record<string, unknown>,
    ctx: SubmissionContext
  ): Promise<SubmissionOutcome> {
    const issues = validateAgainstWidget(widget, envelope.data);
    if (issues.length > 0) {
      throw ApiError.badRequest('Submission failed validation', issues);
    }

    const verdict = rateLimiter.check(ctx.ip, widget.id);
    if (!verdict.allowed) {
      throw ApiError.tooManyRequests(
        `Rate limit exceeded (${verdict.scope} scope)`,
        verdict.retryAfterSeconds
      );
    }

    const spam = evaluateSpam(widget, rawBody, envelope.data);
    if (spam.isSpam) {
      submissionsRepository.recordSpam({
        id: `spam_${crypto.randomBytes(6).toString('hex')}`,
        widgetId: widget.id,
        reason: spam.reason ?? 'unknown',
        ip: ctx.ip,
        createdAt: new Date().toISOString(),
      });
      // Silently accepted from the bot's point of view: no row, no signal.
      return {
        status: 'dropped_spam',
        submission: null,
        message: widget.successMessage,
      };
    }

    const idempotencyKey =
      envelope.idempotencyKey ?? deriveIdempotencyKey(widget.id, envelope.data, ctx.ip);
    const existing = submissionsRepository.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return { status: 'duplicate', submission: existing, message: widget.successMessage };
    }

    // On localhost every visitor is 127.0.0.1, which no provider can resolve.
    // DEMO_VISITOR_IP lets a local demo show real geo without pretending the
    // stored client IP was anything other than what it was.
    const enrichedFromIp =
      isPrivateIp(ctx.ip) && config.geo.demoVisitorIp ? config.geo.demoVisitorIp : ctx.ip;
    const enrichment = await enrichWithGeo(enrichedFromIp);

    const submission: Submission = {
      id: newSubmissionId(),
      widgetId: widget.id,
      tenantId: widget.tenantId,
      idempotencyKey,
      data: envelope.data,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      origin: ctx.origin,
      enrichedFromIp,
      geo: enrichment.geo,
      geoError: enrichment.error,
      status: 'stored',
      sideEffect: { status: 'pending', attempts: 0, lastError: null },
      createdAt: new Date().toISOString(),
    };
    submissionsRepository.create(submission);

    // Queued, not awaited. A dead mail provider cannot reach the visitor.
    sideEffectQueue.enqueue(submission.id);

    return { status: 'stored', submission, message: widget.successMessage };
  },

  listForTenant(tenantId: string, widgetId?: string): Submission[] {
    const rows = submissionsRepository.listForTenant(tenantId);
    return widgetId ? rows.filter((s) => s.widgetId === widgetId) : rows;
  },
};

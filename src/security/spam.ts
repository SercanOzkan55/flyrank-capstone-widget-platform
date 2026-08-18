import crypto from 'crypto';
import { config } from '../config';
import { Widget } from '../types/models';
import { HONEYPOT_FIELD, RENDER_TOKEN_FIELD } from '../validation/schemas';

export interface SpamVerdict {
  isSpam: boolean;
  reason: string | null;
}

const LINK_PATTERN = /(https?:\/\/|www\.)/gi;
const MIN_HUMAN_FILL_MS = 1200;
const RENDER_TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_LINKS_PER_SUBMISSION = 2;

/**
 * Tokens are issued when the widget config is fetched and verified on submit.
 * They are HMACs over widgetId + issue time, so nothing has to be stored, a
 * token cannot be minted by a bot, and a scraped token expires on its own.
 */
export const issueRenderToken = (widgetId: string, now = Date.now()): string => {
  const payload = `${widgetId}.${now}`;
  const signature = crypto
    .createHmac('sha256', config.apiKeyPepper)
    .update(payload)
    .digest('hex')
    .slice(0, 32);
  return `${payload}.${signature}`;
};

const verifyRenderToken = (
  token: string | undefined,
  widgetId: string,
  now: number
): { valid: boolean; issuedAt: number | null } => {
  if (!token) return { valid: false, issuedAt: null };

  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, issuedAt: null };

  const [tokenWidgetId, issuedAtRaw, signature] = parts;
  const expected = crypto
    .createHmac('sha256', config.apiKeyPepper)
    .update(`${tokenWidgetId}.${issuedAtRaw}`)
    .digest('hex')
    .slice(0, 32);

  const signatureOk =
    signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));

  const issuedAt = Number(issuedAtRaw);
  if (!signatureOk || tokenWidgetId !== widgetId || !Number.isFinite(issuedAt)) {
    return { valid: false, issuedAt: null };
  }
  if (now - issuedAt > RENDER_TOKEN_TTL_MS) return { valid: false, issuedAt };

  return { valid: true, issuedAt };
};

/**
 * Three cheap, independent spam signals. Any one of them is enough to drop the
 * submission; none of them tells the bot which one fired.
 */
export const evaluateSpam = (
  widget: Widget,
  body: Record<string, unknown>,
  data: Record<string, string>,
  now = Date.now()
): SpamVerdict => {
  const honeypot = body[HONEYPOT_FIELD];
  if (typeof honeypot === 'string' && honeypot.trim().length > 0) {
    return { isSpam: true, reason: 'honeypot_filled' };
  }

  const token = verifyRenderToken(body[RENDER_TOKEN_FIELD] as string | undefined, widget.id, now);
  if (token.valid && token.issuedAt !== null && now - token.issuedAt < MIN_HUMAN_FILL_MS) {
    return { isSpam: true, reason: 'submitted_too_fast' };
  }

  const combined = Object.values(data).join(' ');
  const links = combined.match(LINK_PATTERN);
  if (links && links.length > MAX_LINKS_PER_SUBMISSION) {
    return { isSpam: true, reason: 'link_flood' };
  }

  return { isSpam: false, reason: null };
};

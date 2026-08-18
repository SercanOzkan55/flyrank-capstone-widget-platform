import { config } from '../config';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitVerdict {
  allowed: boolean;
  scope: 'ip' | 'widget' | null;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counters held in memory: one per IP, one per widget.
 *
 * A flood from a single visitor is stopped by the IP bucket; a flood spread over
 * many IPs against one widget is stopped by the widget bucket. Legitimate
 * traffic to *other* widgets and from other IPs keeps flowing, which is the
 * property PROBE 3 checks. Swapping this for Redis means replacing this file.
 */
class RateLimiter {
  private ipBuckets = new Map<string, Bucket>();
  private widgetBuckets = new Map<string, Bucket>();

  private hit(
    buckets: Map<string, Bucket>,
    key: string,
    limit: number,
    now: number
  ): { allowed: boolean; remaining: number; resetAt: number } {
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + config.rateLimit.windowMs };
      buckets.set(key, fresh);
      return { allowed: true, remaining: limit - 1, resetAt: fresh.resetAt };
    }

    existing.count += 1;
    return {
      allowed: existing.count <= limit,
      remaining: Math.max(0, limit - existing.count),
      resetAt: existing.resetAt,
    };
  }

  check(ip: string, widgetId: string, now = Date.now()): RateLimitVerdict {
    const ipResult = this.hit(this.ipBuckets, ip, config.rateLimit.maxPerIp, now);
    if (!ipResult.allowed) {
      return {
        allowed: false,
        scope: 'ip',
        limit: config.rateLimit.maxPerIp,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((ipResult.resetAt - now) / 1000)),
      };
    }

    const widgetResult = this.hit(this.widgetBuckets, widgetId, config.rateLimit.maxPerWidget, now);
    if (!widgetResult.allowed) {
      return {
        allowed: false,
        scope: 'widget',
        limit: config.rateLimit.maxPerWidget,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((widgetResult.resetAt - now) / 1000)),
      };
    }

    return {
      allowed: true,
      scope: null,
      limit: config.rateLimit.maxPerIp,
      remaining: ipResult.remaining,
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.ipBuckets.clear();
    this.widgetBuckets.clear();
  }
}

export const rateLimiter = new RateLimiter();

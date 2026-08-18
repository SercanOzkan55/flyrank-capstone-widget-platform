import { NextFunction, Request, Response, Router } from 'express';
import { config } from '../config';
import { ApiError } from '../middleware/errors';
import { issueRenderToken } from '../security/spam';
import { submissionsService } from '../services/submissions.service';
import { widgetsService } from '../services/widgets.service';
import { Widget } from '../types/models';
import { widgetBundle } from '../widget/bundle';
import { formatZodIssues, submissionEnvelopeSchema } from '../validation/schemas';

/**
 * Public CORS.
 *
 * Preflight is answered for any origin — the browser has not told us which
 * widget it is about yet, and refusing here would only produce an unhelpful
 * console error. The real POST is where the widget's allow list is enforced: a
 * disallowed origin gets a 403 and, critically, no Access-Control-Allow-Origin
 * header, so the browser refuses to hand the response to the page either way.
 */
const applyCorsHeaders = (req: Request, res: Response): void => {
  const origin = req.header('origin');
  res.setHeader('Access-Control-Allow-Origin', origin ?? '*');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');
  res.setHeader('Access-Control-Max-Age', '86400');
};

const publicCors = (req: Request, res: Response, next: NextFunction): void => {
  applyCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
};

const isOriginAllowed = (widget: Widget, origin: string | null): boolean => {
  if (widget.allowedOrigins.length === 0) return true;
  if (!origin) return true; // server-to-server calls (curl) carry no Origin header
  return widget.allowedOrigins.includes(origin);
};

const clientIpOf = (req: Request): string => {
  // X-Forwarded-For is only honoured for demo purposes so a probe can pretend to
  // arrive from a public IP; a real deployment would trust it only behind a proxy.
  const forwarded = req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return (req.ip || req.socket.remoteAddress || '0.0.0.0').replace('::ffff:', '');
};

export const createPublicRouter = (): Router => {
  const router = Router();
  router.use(publicCors);

  // --- versioned widget bundle ---------------------------------------------
  router.get(`/${widgetBundle.filename}`, (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', `public, max-age=${config.cache.bundleMaxAge}, immutable`);
    res.setHeader('ETag', widgetBundle.etag);
    if (req.header('if-none-match') === widgetBundle.etag) {
      res.status(304).end();
      return;
    }
    res.status(200).send(widgetBundle.source);
  });

  // --- public widget config -------------------------------------------------
  router.get('/public/widgets/:id/config', (req, res, next) => {
    try {
      const widget = widgetsService.getPublic(req.params.id);
      const etag = `"${widget.id}-v${widget.configVersion}"`;

      res.setHeader('Cache-Control', `public, max-age=${config.cache.configMaxAge}`);
      res.setHeader('ETag', etag);

      if (req.header('if-none-match') === etag) {
        res.status(304).end();
        return;
      }

      // Deliberately small: only what the renderer needs. No tenant id, no
      // allow list, no internal timestamps.
      res.status(200).json({
        ok: true,
        data: {
          id: widget.id,
          type: widget.type,
          title: widget.title,
          description: widget.description,
          fields: widget.fields,
          buttonText: widget.buttonText,
          successMessage: widget.successMessage,
          display: widget.display,
          renderToken: issueRenderToken(widget.id),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // --- public submission ----------------------------------------------------
  router.post('/public/submissions', async (req, res, next) => {
    try {
      const parsed = submissionEnvelopeSchema.safeParse(req.body);
      if (!parsed.success) {
        throw ApiError.badRequest('Malformed submission payload', formatZodIssues(parsed.error));
      }

      const widget = widgetsService.getPublic(parsed.data.widgetId);
      const origin = req.header('origin') ?? null;

      if (!isOriginAllowed(widget, origin)) {
        // No ACAO header for a rejected origin.
        res.removeHeader('Access-Control-Allow-Origin');
        throw ApiError.forbidden(`Origin ${origin} is not allowed for this widget`);
      }

      const headerKey = req.header('idempotency-key');
      const outcome = await submissionsService.accept(
        widget,
        { ...parsed.data, idempotencyKey: parsed.data.idempotencyKey ?? headerKey },
        req.body as Record<string, unknown>,
        {
          ip: clientIpOf(req),
          userAgent: req.header('user-agent') ?? null,
          origin,
        }
      );

      // A dropped-spam response is deliberately indistinguishable from a happy
      // one: the bot learns nothing about which control fired. The proof it was
      // dropped lives in the dashboard (no row, spam counter incremented).
      res.status(outcome.status === 'stored' ? 201 : 200).json({
        ok: true,
        message: outcome.message,
        data: {
          submissionId: outcome.submission ? outcome.submission.id : null,
          status: outcome.status === 'dropped_spam' ? 'accepted' : outcome.status,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
};

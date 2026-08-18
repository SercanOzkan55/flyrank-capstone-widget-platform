import { Router } from 'express';
import { config, WIDGET_BUNDLE_VERSION } from '../config';
import { db, LATEST_SCHEMA_VERSION } from '../db/store';
import { providerHealth } from '../enrichment/providers';
import { notifierControl } from '../jobs/notifier';
import { sideEffectQueue } from '../jobs/sideEffectQueue';
import { AuthenticatedRequest, currentTenant, requireTenant } from '../middleware/auth';
import { ApiError } from '../middleware/errors';
import { rateLimiter } from '../middleware/rateLimit';
import { analyticsService } from '../services/analytics.service';
import { submissionsService } from '../services/submissions.service';
import { embedSnippetFor, widgetsService } from '../services/widgets.service';
import { widgetBundle } from '../widget/bundle';
import { createWidgetSchema, formatZodIssues, updateWidgetSchema } from '../validation/schemas';

export const createAdminRouter = (): Router => {
  const router = Router();
  router.use(requireTenant);

  // --- widget CRUD ----------------------------------------------------------
  router.post('/widgets', (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = createWidgetSchema.safeParse(req.body);
      if (!parsed.success) {
        throw ApiError.badRequest('Invalid widget definition', formatZodIssues(parsed.error));
      }
      const widget = widgetsService.create(currentTenant(req).id, parsed.data);
      res.status(201).json({
        ok: true,
        data: { ...widget, embedSnippet: embedSnippetFor(widget) },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/widgets', (req: AuthenticatedRequest, res, next) => {
    try {
      const widgets = widgetsService.list(currentTenant(req).id);
      res.json({
        ok: true,
        data: widgets.map((w) => ({ ...w, embedSnippet: embedSnippetFor(w) })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/widgets/:id', (req: AuthenticatedRequest, res, next) => {
    try {
      const widget = widgetsService.get(currentTenant(req).id, req.params.id);
      res.json({ ok: true, data: { ...widget, embedSnippet: embedSnippetFor(widget) } });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/widgets/:id', (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = updateWidgetSchema.safeParse(req.body);
      if (!parsed.success) {
        throw ApiError.badRequest('Invalid widget update', formatZodIssues(parsed.error));
      }
      const widget = widgetsService.update(currentTenant(req).id, req.params.id, parsed.data);
      res.json({ ok: true, data: { ...widget, embedSnippet: embedSnippetFor(widget) } });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/widgets/:id', (req: AuthenticatedRequest, res, next) => {
    try {
      widgetsService.remove(currentTenant(req).id, req.params.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/widgets/:id/embed', (req: AuthenticatedRequest, res, next) => {
    try {
      const widget = widgetsService.get(currentTenant(req).id, req.params.id);
      res.json({
        ok: true,
        data: {
          widgetId: widget.id,
          bundleVersion: WIDGET_BUNDLE_VERSION,
          bundleUrl: `${config.publicBaseUrl}/${widgetBundle.filename}?id=${widget.id}`,
          configUrl: `${config.publicBaseUrl}/public/widgets/${widget.id}/config`,
          embedSnippet: embedSnippetFor(widget),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // --- dashboard ------------------------------------------------------------
  router.get('/submissions', (req: AuthenticatedRequest, res, next) => {
    try {
      const widgetId = typeof req.query.widgetId === 'string' ? req.query.widgetId : undefined;
      const limit = Math.min(Number(req.query.limit) || 50, 200);
      const rows = submissionsService.listForTenant(currentTenant(req).id, widgetId);
      res.json({ ok: true, data: rows.slice(0, limit), meta: { total: rows.length, limit } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/stats', (req: AuthenticatedRequest, res, next) => {
    try {
      res.json({ ok: true, data: analyticsService.forTenant(currentTenant(req).id) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/alerts', (_req: AuthenticatedRequest, res) => {
    res.json({ ok: true, data: db.listAlerts() });
  });

  router.get('/jobs', (_req: AuthenticatedRequest, res) => {
    res.json({ ok: true, data: db.listJobs() });
  });

  // --- system + demo controls ----------------------------------------------
  // Authenticated on purpose: a public kill switch for the geo chain would be a
  // denial-of-service button.
  router.get('/system/health', (_req: AuthenticatedRequest, res) => {
    res.json({
      ok: true,
      data: {
        schemaVersion: db.schemaVersion(),
        expectedSchemaVersion: LATEST_SCHEMA_VERSION,
        migrationsAppliedThisBoot: db.migrationsApplied(),
        bundle: { version: widgetBundle.version, bytes: widgetBundle.bytes, etag: widgetBundle.etag },
        geoMode: config.geo.mode,
        geoProviders: { a: providerHealth.a, b: providerHealth.b },
        sideEffectMode: config.sideEffect.mode,
        forcedSideEffectFailure: notifierControl.forceFailure,
      },
    });
  });

  router.post('/system/geo-providers', (req: AuthenticatedRequest, res, next) => {
    try {
      const { a, b } = req.body ?? {};
      if (typeof a === 'boolean') providerHealth.a = a;
      if (typeof b === 'boolean') providerHealth.b = b;
      if (typeof a !== 'boolean' && typeof b !== 'boolean') {
        throw ApiError.badRequest('Send { "a": boolean } and/or { "b": boolean }');
      }
      res.json({ ok: true, data: { a: providerHealth.a, b: providerHealth.b } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/system/side-effect', (req: AuthenticatedRequest, res, next) => {
    try {
      const { forceFailure } = req.body ?? {};
      if (typeof forceFailure !== 'boolean') {
        throw ApiError.badRequest('Send { "forceFailure": boolean }');
      }
      notifierControl.forceFailure = forceFailure;
      res.json({ ok: true, data: { forceFailure: notifierControl.forceFailure } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/system/drain-jobs', async (_req: AuthenticatedRequest, res) => {
    await sideEffectQueue.drain();
    res.json({ ok: true, data: { jobs: db.listJobs().length } });
  });

  router.post('/system/reset-rate-limits', (_req: AuthenticatedRequest, res) => {
    rateLimiter.reset();
    res.json({ ok: true, data: { reset: true } });
  });

  return router;
};

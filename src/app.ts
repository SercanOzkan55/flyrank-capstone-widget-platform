import cors from 'cors';
import express from 'express';
import path from 'path';
import { config } from './config';
import { errorHandler, notFoundHandler } from './middleware/errors';
import { createAdminRouter } from './routes/admin';
import { createPublicRouter } from './routes/public';

export function createApp(): express.Application {
  const app = express();

  // Express would otherwise trust nothing and report ::1 for every visitor.
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  // The body limit is the first line of defence: an oversized payload is
  // rejected by the parser with a 413 before any handler allocates for it.
  app.use(express.json({ limit: config.maxSubmissionBytes }));

  // Public routes ship their own per-widget CORS; this covers the owner APIs.
  app.use('/api', cors(), createAdminRouter());

  app.use(createPublicRouter());

  app.use(express.static(path.resolve(__dirname, '../public')));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'healthy',
      service: 'flyrank-capstone-widget-platform',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { db } from '../db/store';
import { Tenant } from '../types/models';
import { ApiError } from './errors';

export interface AuthenticatedRequest extends Request {
  tenant?: Tenant;
}

/** Keys live in the database only as sha256(pepper + key). */
export const hashApiKey = (apiKey: string): string =>
  crypto.createHash('sha256').update(config.apiKeyPepper + apiKey).digest('hex');

const extractApiKey = (req: Request): string | null => {
  const header = req.header('authorization');
  if (header && header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  const alt = req.header('x-api-key');
  return alt ? alt.trim() : null;
};

/**
 * Admin authentication. Resolves the caller to exactly one tenant; every
 * downstream query is then scoped by tenant.id, which is what makes the
 * isolation guarantee real rather than a UI convention.
 */
export const requireTenant = (
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void => {
  const apiKey = extractApiKey(req);
  if (!apiKey) return next(ApiError.unauthorized());

  const tenant = db.findTenantByApiKeyHash(hashApiKey(apiKey));
  if (!tenant) return next(ApiError.unauthorized());

  req.tenant = tenant;
  next();
};

export const currentTenant = (req: AuthenticatedRequest): Tenant => {
  if (!req.tenant) throw ApiError.unauthorized();
  return req.tenant;
};

import { GeoData } from '../types/models';
import { GeoProvider, providerA, providerB } from './providers';

export interface EnrichmentResult {
  geo: GeoData | null;
  error: string | null;
  attempts: { provider: string; ok: boolean; error?: string }[];
}

const PRIVATE_IP_PATTERN = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|localhost$)/;

export const isPrivateIp = (ip: string): boolean => PRIVATE_IP_PATTERN.test(ip);

/**
 * Provider A, then provider B, then degrade.
 *
 * This function never throws. Enrichment is decoration, not a precondition for
 * storing a lead — a dead upstream must cost the visitor nothing.
 */
export const enrichWithGeo = async (
  ip: string,
  chain: GeoProvider[] = [providerA, providerB]
): Promise<EnrichmentResult> => {
  const attempts: EnrichmentResult['attempts'] = [];

  if (isPrivateIp(ip)) {
    return { geo: null, error: 'private_ip_not_geolocatable', attempts };
  }

  for (const provider of chain) {
    try {
      const geo = await provider.lookup(ip);
      attempts.push({ provider: provider.name, ok: true });
      return { geo, error: null, attempts };
    } catch (err) {
      attempts.push({ provider: provider.name, ok: false, error: (err as Error).message });
    }
  }

  return { geo: null, error: 'all_geo_providers_failed', attempts };
};

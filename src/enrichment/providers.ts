import { config } from '../config';
import { GeoData } from '../types/models';

export interface GeoProvider {
  name: string;
  lookup(ip: string): Promise<GeoData>;
}

/**
 * Demo/test switchboard. Flipping a provider "down" at runtime is what lets the
 * fallback chain be shown live (§13 step 5) and asserted deterministically in
 * tests, without depending on a real API actually being unreachable.
 */
export const providerHealth = {
  a: true,
  b: true,
  reset(): void {
    this.a = true;
    this.b = true;
  },
};

const fetchJson = async (url: string): Promise<any> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.geo.timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
};

/** Deterministic pseudo-geo derived from the IP, used when GEO_MODE=mock. */
const mockGeoFor = (ip: string, provider: string): GeoData => {
  const table: Record<string, Omit<GeoData, 'provider'>> = {
    '8.8.8.8': {
      country: 'United States',
      countryCode: 'US',
      city: 'Mountain View',
      region: 'California',
      latitude: 37.386,
      longitude: -122.084,
    },
    '78.171.0.1': {
      country: 'Turkey',
      countryCode: 'TR',
      city: 'Istanbul',
      region: 'Istanbul',
      latitude: 41.0082,
      longitude: 28.9784,
    },
    '9.9.9.9': {
      country: 'Germany',
      countryCode: 'DE',
      city: 'Berlin',
      region: 'Berlin',
      latitude: 52.52,
      longitude: 13.405,
    },
  };

  const fallback = {
    country: 'Netherlands',
    countryCode: 'NL',
    city: 'Amsterdam',
    region: 'North Holland',
    latitude: 52.374,
    longitude: 4.89,
  };

  return { provider, ...(table[ip] ?? fallback) };
};

export const providerA: GeoProvider = {
  name: 'ip-api.com',
  async lookup(ip: string): Promise<GeoData> {
    if (!providerHealth.a) throw new Error('provider A disabled');

    if (config.geo.mode === 'mock') return mockGeoFor(ip, this.name);

    const json = await fetchJson(`${config.geo.providerAUrl}/${encodeURIComponent(ip)}`);
    if (json.status !== 'success') throw new Error(json.message || 'lookup failed');
    return {
      provider: this.name,
      country: json.country ?? null,
      countryCode: json.countryCode ?? null,
      city: json.city ?? null,
      region: json.regionName ?? null,
      latitude: json.lat ?? null,
      longitude: json.lon ?? null,
    };
  },
};

export const providerB: GeoProvider = {
  name: 'ipapi.co',
  async lookup(ip: string): Promise<GeoData> {
    if (!providerHealth.b) throw new Error('provider B disabled');

    if (config.geo.mode === 'mock') return mockGeoFor(ip, this.name);

    const json = await fetchJson(`${config.geo.providerBUrl}/${encodeURIComponent(ip)}/json/`);
    if (json.error) throw new Error(json.reason || 'lookup failed');
    return {
      provider: this.name,
      country: json.country_name ?? null,
      countryCode: json.country_code ?? null,
      city: json.city ?? null,
      region: json.region ?? null,
      latitude: json.latitude ?? null,
      longitude: json.longitude ?? null,
    };
  },
};

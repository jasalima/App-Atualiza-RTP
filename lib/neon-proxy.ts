// The browser reaches Neon (Data API and file storage) through this app's own address, rewritten
// to Neon by next.config.ts. Some networks fail to resolve *.neon.tech (net::ERR_NAME_NOT_RESOLVED)
// while the app's domain works; with the proxy only the app's domain needs to resolve.
export const DATA_PROXY = '/_neon/data';
export const STORAGE_PROXY = '/_neon/storage';

const isNeon = (host: string) => /(^|\.)neon\.tech$/i.test(host);

/**
 * A signed storage URL (https://<storage>/<bucket>/<key>?X-Amz-…) as the same request through the
 * app: /_neon/storage/<bucket>/<key>?X-Amz-…. Path and query are kept byte for byte, so the
 * signature still matches. Other URLs are returned unchanged.
 */
export function viaApp(url: string) {
  try {
    const u = new URL(url);
    return isNeon(u.hostname) ? `${STORAGE_PROXY}${u.pathname}${u.search}` : url;
  } catch { return url; }
}

/** next.config.ts rewrites: the proxy paths to the Neon endpoints configured at build time. */
export function neonRewrites(env: { data?: string; storage?: string }) {
  const base = (v?: string) => { try { return v ? new URL(v).toString().replace(/\/+$/, '') : null; } catch { return null; } };
  const data = base(env.data), storage = base(env.storage);
  return [
    ...(data ? [{ source: `${DATA_PROXY}/:path*`, destination: `${data}/:path*` }] : []),
    ...(storage ? [{ source: `${STORAGE_PROXY}/:path*`, destination: `${storage}/:path*` }] : [])
  ];
}

import type { NextConfig } from 'next';
import { neonRewrites } from './lib/neon-proxy';

const nextConfig: NextConfig = {
  output: 'standalone',
  // pdfkit reads its standard-font metrics (js/data/*.afm) from disk at runtime;
  // bundling it broke that path in production (ENOENT Helvetica.afm), so it is
  // loaded from node_modules and its data folder is traced into the export route.
  serverExternalPackages: ['pdf-parse', 'mammoth', 'pdfkit'],
  outputFileTracingIncludes: {
    '/api/reports/*/export/*': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/travel/export': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/travel/reports/*/export': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/travel/send': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/documents/send': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/signatures/*/file': ['./node_modules/pdfkit/js/data/**/*'],
    // Signatures render the signed PDF after each step; atas render their official PDF.
    '/api/signatures': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/signatures/*/sign': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/minutes/*/pdf': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/minutes/*/send': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/minutes/*/invitations': ['./node_modules/pdfkit/js/data/**/*'],
    '/api/external-signatures/*': ['./node_modules/pdfkit/js/data/**/*'],
    // Comprovante técnico de assinaturas (evidence report).
    '/api/public/evidence-report/*': ['./node_modules/pdfkit/js/data/**/*']
  },
  // Data API and file storage through the app's own domain (see lib/neon-proxy).
  async rewrites() {
    return neonRewrites({ data: process.env.NEXT_PUBLIC_NEON_DATA_API_URL, storage: process.env.AWS_ENDPOINT_URL_S3 });
  },
  async headers() {
    return [{ source: '/assinar-externo/:path*', headers: [
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Cache-Control', value: 'private, no-store' },
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }
    ] }, {
      source: '/sw.js',
      headers: [
        { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" }
      ]
    }];
  },
  // agentUpgrade: Next.js tells coding agents about new security releases.
  experimental: { serverActions: { bodySizeLimit: '20mb' }, agentUpgrade: 'security' }
};

export default nextConfig;

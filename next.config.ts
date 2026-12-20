import { createRequire } from 'node:module';
import { join, relative, sep } from 'node:path';
import type { NextConfig } from 'next';
import { strictTransportSecurity } from './src/lib/security/headers';

const root = process.cwd();
const decoder = createRequire(join(root, 'package.json')).resolve('decode-named-character-reference');
const nextConfig: NextConfig = {
  turbopack: {
    // Worker chunks use the browser export conditions; the DOM decoder
    // cannot run there. Use the package's portable decoder instead.
    resolveAlias: {
      'decode-named-character-reference': './' + relative(root, decoder).split(sep).join('/'),
    },
  },
  poweredByHeader: false,
  experimental: { serverActions: { allowedOrigins: [], bodySizeLimit: '2mb' } },
  async headers() {
    // Use the externally configured URL, not the internal transport or a
    // client-supplied forwarding header.
    const hsts = strictTransportSecurity(process.env.SITE_URL ?? '', process.env.NODE_ENV === 'production');
    const baseline = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ];
    if (hsts) baseline.push({ key: 'Strict-Transport-Security', value: hsts });
    return [
      { source: '/:path*', headers: baseline },
      ...['/login', '/studio/:path*', '/api/:path*', '/auth/callback'].map(source => ({
        source,
        headers: [{ key: 'Cache-Control', value: 'private, no-store' }],
      })),
      ...['/auth/callback'].map(source => ({
        source,
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      })),
    ];
  },
};

export default nextConfig;

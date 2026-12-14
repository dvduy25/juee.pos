import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';
import { fileURLToPath } from 'node:url';
import { localAdminApi } from './local-api.mjs';

export default function config(phase) {
  const development = phase === PHASE_DEVELOPMENT_SERVER;
  const origin = localAdminApi(process.env.API_ORIGIN);
  return {
    poweredByHeader: false,
    outputFileTracingRoot: fileURLToPath(new URL('.', import.meta.url)),
    distDir: development ? '.next-dev' : '.next',
    async headers() {
      return [{ source: '/:path*', headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ] }];
    },
    async rewrites() {
      return [
        { source: '/api/v1/admin-auth/:path*', destination: `${origin.origin}/api/v1/admin-auth/:path*` },
        { source: '/api/v1/platform/:path*', destination: `${origin.origin}/api/v1/platform/:path*` },
      ];
    },
  };
}

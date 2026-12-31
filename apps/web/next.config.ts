import type { NextConfig } from 'next';

/**
 * Security headers for every page. Scripts are not restricted here (Next.js inlines its bootstrap scripts); the policy
 * limits framing to this site (document previews frame same-origin PDFs), forms and <base> to this origin, and plugins.
 * HSTS belongs to the TLS-terminating reverse proxy (docs/getting-started/self-hosting.md).
 */
export const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)' },
];

const config: NextConfig = {
  reactStrictMode: true,
  // `next dev` would add upgrade reminders to apps/web/AGENTS.md in every working copy. Updates come through Dependabot.
  experimental: { agentUpgrade: false },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The offline service worker is always fetched fresh so a new version takes over at once.
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: `${process.env.API_INTERNAL_URL || 'http://127.0.0.1:4100'}/api/v1/:path*`,
      },
    ];
  },
};
export default config;

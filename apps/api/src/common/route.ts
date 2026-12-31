import type { Request } from 'express';

/**
 * The route that answers a request, as it is declared (`/clients/:id/billing`), without the /api/v1 prefix. Every rule
 * about routes matches this.
 */
export function routeOf(req: Pick<Request, 'route'>): string {
  const path: unknown = (req.route as { path?: unknown } | undefined)?.path;
  if (typeof path !== 'string') throw new Error('Only a matched route has rules');
  return path.replace(/^\/api\/v1/, '') || '/';
}

/** The id after a route's first segment (`/clients/:id/…`), or null when the route has none there. */
export function recordIdOf(req: Pick<Request, 'route' | 'params'>): string | null {
  const segment = routeOf(req).split('/')[2];
  const value = segment?.startsWith(':') ? req.params[segment.slice(1)] : undefined;
  return typeof value === 'string' ? value : null;
}

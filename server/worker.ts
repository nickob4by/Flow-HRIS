import type { ExecutionContext } from 'hono';
import { app } from './app.ts';
import type { AppBindings } from './edgeContext.ts';

function applySecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(
    request: Request,
    env: AppBindings,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      const res = await app.fetch(request, env, ctx);
      return applySecurityHeaders(res);
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        return applySecurityHeaders(assetRes);
      }
      // SPA fallback to /index.html for client-side routes
      const indexUrl = new URL('/index.html', url.origin);
      const spaRes = await env.ASSETS.fetch(new Request(indexUrl.toString(), request));
      return applySecurityHeaders(spaRes);
    }

    return new Response('Not Found', { status: 404 });
  },
};

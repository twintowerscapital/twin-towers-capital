export async function onRequestGet(context) {
  const { request, env } = context;
  const name = new URL(request.url).pathname.replace(/^\/uploads\//, '');
  if (!name || name.includes('..') || name.includes('/')) {
    return new Response('Not found', { status: 404 });
  }

  if (env.UPLOADS) {
    try {
      const object = await env.UPLOADS.get(name);
      if (object) {
        return new Response(object.body, {
          headers: {
            'content-type': object.httpMetadata?.contentType || 'application/octet-stream',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        });
      }
    } catch {
      // R2 is optional; a lookup failure must not block a bundled Pages asset.
    }
  }

  // Static files under /uploads/ are deployed as Pages assets.
  // context.next() serves the asset without requiring an R2 binding.
  if (typeof context.next === 'function') {
    const response = await context.next();
    if (response && response.ok) return response;
  }

  return new Response('Not found', { status: 404 });
}

export async function onRequestGet({ request, env }) {
  if (!env.UPLOADS) return new Response('Uploads storage is not configured', { status: 503 });
  const name = new URL(request.url).pathname.replace(/^\/uploads\//, '');
  if (!name || name.includes('..') || name.includes('/')) return new Response('Not found', { status: 404 });
  const object = await env.UPLOADS.get(name);
  if (!object) return new Response('Not found', { status: 404 });
  return new Response(object.body, { headers: { 'content-type': object.httpMetadata?.contentType || 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' } });
}

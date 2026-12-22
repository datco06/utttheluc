export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin');
  const headers = { 'Cache-Control': 'no-store' };
  if (origin && origin !== new URL(request.url).origin) {
    return Response.json({ error: 'forbidden' }, { status: 403, headers });
  }

  // Git can deploy the site before the separate Worker is attached.
  if (!env.ENROLLMENT_QUEUE) {
    return Response.json({ mode: 'disabled' }, { headers });
  }

  try {
    return await env.ENROLLMENT_QUEUE.getByName('utt-event').fetch(request);
  } catch {
    return Response.json({ error: 'queue_unavailable' }, { status: 503, headers });
  }
}

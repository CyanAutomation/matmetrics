type ControlEnvironment = {
  DB: D1Database;
  MATPORT_REHEARSAL_ROUTE_CONTROL?: string;
  MATPORT_REHEARSAL_DATA_ORIGIN?: string;
  MATPORT_REHEARSAL_EXPIRES_AT?: string;
};

function isIsolatedControl(request: Request, env: ControlEnvironment): boolean {
  const origin = new URL(request.url).origin;
  const remaining = Date.parse(env.MATPORT_REHEARSAL_EXPIRES_AT ?? '') - Date.now();
  return origin === env.MATPORT_REHEARSAL_DATA_ORIGIN &&
    /^https:\/\/matport-gate-data-20261224\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(origin) &&
    Number.isFinite(remaining) && remaining > 0 && remaining <= 30 * 60_000;
}

// The operator changes only the isolated D1 row. No HTTP write route is exposed.
export async function rehearsalRouteResponse(request: Request, env: ControlEnvironment, counts: unknown): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' };
  if (env.MATPORT_REHEARSAL_ROUTE_CONTROL !== 'enabled') return Response.json(counts, { headers });
  if (!counts || typeof counts !== 'object' || !isIsolatedControl(request, env)) return new Response(null, { status: 503 });
  try {
    const row = await env.DB.prepare('SELECT mode FROM rehearsal_route_control WHERE id = 1').first<{ mode: string }>();
    if (row?.mode !== 'pilot' && row?.mode !== 'rollback') return new Response(null, { status: 503 });
    return Response.json({ ...counts, rehearsalMode: row.mode }, { headers });
  } catch { return new Response(null, { status: 503 }); }
}

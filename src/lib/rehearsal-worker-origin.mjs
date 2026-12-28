const roles = new Set(['identity', 'legacy', 'data', 'keiko']);
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// The run and account must be supplied together. Without either, retain the
// original fixed rehearsal names for existing local and hosted callers.
export function isRehearsalWorkerOrigin(origin, allowedRoles, env) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin || url.protocol !== 'https:' || url.port) return false;
  const run = env.MATPORT_REHEARSAL_RUN_ID;
  const account = env.MATPORT_REHEARSAL_WORKERS_SUBDOMAIN;
  if (run === undefined && account === undefined) {
    const match = /^matport-gate-(identity|legacy|data|keiko)-20261224\.([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.workers\.dev$/.exec(url.hostname);
    return !!match && allowedRoles.includes(match[1]);
  }
  if (!/^\d{8}-\d{4}$/.test(run ?? '') || !label.test(account ?? '')) return false;
  return allowedRoles.some((role) => roles.has(role) &&
    origin === `https://matport-gate-${role}-${run}.${account}.workers.dev`);
}

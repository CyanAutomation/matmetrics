const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const deploymentLabels = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Match Vercel's immutable deployment hostname against explicitly configured
// project and team slugs. Project aliases have no deployment label and fail.
export function isConfiguredMatMetricsPreviewOrigin(origin, env) {
  const project = env.MATMETRICS_REHEARSAL_PREVIEW_PROJECT_NAME;
  const team = env.MATMETRICS_REHEARSAL_PREVIEW_TEAM_SLUG;
  if (typeof project !== 'string' || !label.test(project) ||
      typeof team !== 'string' || !label.test(team)) return false;

  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin || url.protocol !== 'https:' || url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) return false;

  const prefix = `${project}-`;
  const suffix = `-${team}.vercel.app`;
  if (!url.hostname.startsWith(prefix) || !url.hostname.endsWith(suffix)) return false;
  const deployment = url.hostname.slice(prefix.length, -suffix.length);
  return deploymentLabels.test(deployment);
}

export type RehearsalWorkerRole = 'identity' | 'legacy' | 'data' | 'keiko';
export type RehearsalWorkerScope = {
  MATPORT_REHEARSAL_RUN_ID?: string;
  MATPORT_REHEARSAL_WORKERS_SUBDOMAIN?: string;
};
export function isRehearsalWorkerOrigin(
  origin: string, roles: readonly RehearsalWorkerRole[], env: RehearsalWorkerScope,
): boolean;

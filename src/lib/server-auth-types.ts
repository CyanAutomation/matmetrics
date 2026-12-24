export type AuthenticatedPrincipal = {
  /** Provider-specific subject. */
  userId: string;
  /** Stable MatMetrics account key used to scope application data. */
  appUserId: string;
  provider: 'better-auth' | 'test';
  email: string | null;
  displayName: string | null;
  emailVerified: boolean;
  /** Set only after issuer-specific signature and claim verification. */
  verifiedIssuer?: string;
  /** Present only after the server gate verifies the enrolled account mapping. */
  oneAccountRoute?: {
    application: 'matmetrics' | 'matport';
    writer: 'matmetrics' | 'matport';
    session: 'matmetrics' | 'matport';
  };
};

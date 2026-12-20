const NETWORK_AUTH_ERROR = /network request failed/i;

export function getAuthErrorMessage(
  error: unknown,
  fallback = 'Authentication failed. Please try again.'
): string {
  const message = error instanceof Error ? error.message : '';

  if (NETWORK_AUTH_ERROR.test(message)) {
    return 'Unable to reach the sign-in service. Check your connection and try again.';
  }

  return message || fallback;
}

export type PasskeySignInFailure =
  | { kind: 'cancelled' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'error'; message: string };

function getErrorName(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('name' in error)) {
    return null;
  }

  return typeof error.name === 'string' ? error.name : null;
}

export function classifyPasskeySignInFailure(
  error: unknown
): PasskeySignInFailure {
  const errorName = getErrorName(error);

  if (errorName === 'AbortError' || errorName === 'NotAllowedError') {
    return { kind: 'cancelled' };
  }

  if (errorName === 'NotSupportedError') {
    return {
      kind: 'unavailable',
      message:
        "Passkeys aren't available in this browser or on this device. Use email and password to sign in.",
    };
  }

  return {
    kind: 'error',
    message: getAuthErrorMessage(
      error,
      'Could not sign in with a passkey. Please try again.'
    ),
  };
}

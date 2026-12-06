// F01 §8.13 / §12.8: any request that answers STEP_UP_REQUIRED opens the step-up dialog, then is
// sent again once the user confirmed. One gate for the whole app, wrapped around `fetch`.
type Handler = () => Promise<boolean>;

let handler: Handler | null = null;
let inFlight: Promise<boolean> | null = null;

export const stepUpGate = {
  /** The mounted dialog host registers itself; returns the way to unregister. */
  register(next: Handler): () => void {
    handler = next;
    return () => {
      if (handler === next) handler = null;
    };
  },
  /** Opens the dialog (once, however many requests wait) and resolves with `true` when confirmed. */
  request(): Promise<boolean> {
    if (!handler) return Promise.resolve(false);
    inFlight ??= handler().finally(() => {
      inFlight = null;
    });
    return inFlight;
  },
};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

async function isStepUpAnswer(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  try {
    const body = (await response.clone().json()) as { errors?: { code?: string }[] } | null;
    return body?.errors?.[0]?.code === 'STEP_UP_REQUIRED';
  } catch {
    return false;
  }
}

/**
 * `fetch` that confirms the user and retries the request once when the API asks for a step-up.
 * The step-up and sign-in calls themselves are passed through (they would loop).
 */
export function withStepUp(
  base: typeof fetch = (...args) => globalThis.fetch(...args),
): typeof fetch {
  return async (input, init) => {
    const response = await base(input, init);
    const url = urlOf(input);
    if (url.includes('/me/step-up') || url.includes('/auth/')) return response;
    if (!(await isStepUpAnswer(response))) return response;
    return (await stepUpGate.request()) ? base(input, init) : response;
  };
}

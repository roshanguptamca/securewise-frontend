import type { GenericAbortSignal } from "axios";

export const SHUTDOWN_MESSAGE =
  "Worker is shutting down. Your assessment will be retried automatically.";

let pendingRetries = 0;
let nonRecoverableRetries = 0;
let retryProblem = false;
let assessmentUser: string | null = null;
const listeners = new Set<() => void>();
const retryControllers = new Set<AbortController>();

export function setAssessmentUser(id: number | null) {
  const next =
    typeof id === "number" && Number.isSafeInteger(id) && id > 0
      ? String(id)
      : null;
  if (next !== assessmentUser) {
    for (const controller of retryControllers) controller.abort();
    assessmentUser = next;
    retryProblem = false;
    notifyListeners();
  }
}

export function getAssessmentUser() {
  return assessmentUser;
}

function notifyListeners() {
  for (const listener of listeners) listener();
}

export function subscribeToAssessmentRetries(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function hasAssessmentRetries() {
  return pendingRetries > 0;
}

export function hasNonRecoverableAssessmentRetries() {
  return nonRecoverableRetries > 0;
}

export function hasAssessmentRetryProblem() {
  return retryProblem;
}

export function reportAssessmentRetryProblem() {
  retryProblem = true;
  notifyListeners();
}

export function isAssessmentSubmission(method?: string, url?: string) {
  return (
    method?.toLowerCase() === "post" &&
    typeof url === "string" &&
    /^\/securewise\/(?:scans\/(?:|public-https-check\/|[^/]+\/(?:start|retry)\/)|autopentest\/sessions\/(?:|[^/]+\/(?:retry|execute-approved)\/))$/.test(
      url,
    )
  );
}

export function isShutdownResponse(status: number | undefined, body: unknown) {
  return (
    status === 503 &&
    typeof body === "object" &&
    body !== null &&
    "detail" in body &&
    body.detail === SHUTDOWN_MESSAGE
  );
}

function wait(seconds: number, signal?: GenericAbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Request cancelled", "AbortError"));
      return;
    }
    const cleanup = () => signal?.removeEventListener?.("abort", cancel);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, seconds * 1000);
    const cancel = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException("Request cancelled", "AbortError"));
    };
    signal?.addEventListener?.("abort", cancel);
  });
}

export async function retryAfterShutdown<T>(
  attempt: () => Promise<T>,
  signal?: GenericAbortSignal,
  reloadRecoverable = false,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener?.("abort", cancel);
  retryControllers.add(controller);
  pendingRetries += 1;
  if (!reloadRecoverable) nonRecoverableRetries += 1;
  notifyListeners();
  try {
    while (true) {
      await wait(30, controller.signal);
      try {
        return await attempt();
      } catch (error) {
        const response = (
          error as { response?: { status?: number; data?: unknown } }
        )?.response;
        if (!isShutdownResponse(response?.status, response?.data)) throw error;
      }
    }
  } finally {
    signal?.removeEventListener?.("abort", cancel);
    retryControllers.delete(controller);
    pendingRetries -= 1;
    if (!reloadRecoverable) nonRecoverableRetries -= 1;
    notifyListeners();
  }
}

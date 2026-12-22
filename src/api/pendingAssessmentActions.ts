const STORAGE_KEY = "securewise:pending-assessment-actions:v1";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ACTION_URL = new RegExp(
  `^/securewise/(?:scans/${UUID}/(?:start|retry)|autopentest/sessions/${UUID}/(?:retry|execute-approved))/$`,
  "i",
);
const KEY = new RegExp(`^u[1-9][0-9]*\\.${UUID}$`, "i");
const MAX_ACTIONS = 50;

export interface PendingAssessmentAction {
  url: string;
  key: string;
  state: "pending" | "failed";
}

function validAction(value: unknown): value is PendingAssessmentAction {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  return (
    Object.keys(action).length === 3 &&
    typeof action.url === "string" &&
    ACTION_URL.test(action.url) &&
    typeof action.key === "string" &&
    KEY.test(action.key) &&
    (action.state === "pending" || action.state === "failed")
  );
}

export function readPendingAssessmentActions(): PendingAssessmentAction[] {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (raw === null) return [];
  if (raw.length > 16_384) throw new Error("Invalid saved assessment actions.");
  const actions: unknown = JSON.parse(raw);
  if (
    !Array.isArray(actions) ||
    actions.length > MAX_ACTIONS ||
    !actions.every(validAction)
  ) {
    throw new Error("Invalid saved assessment actions.");
  }
  return actions;
}

export function rememberPendingAssessmentAction(
  url: string | undefined,
  key: string,
  body: unknown,
): boolean {
  if (body !== undefined && body !== null && body !== "" && body !== "{}")
    return false;
  const action = { url, key, state: "pending" };
  if (!validAction(action)) return false;
  const actions = readPendingAssessmentActions();
  const existing = actions.find((item) => item.key === key);
  if (existing) {
    if (existing.url !== url || existing.state !== "pending") {
      throw new Error("Conflicting saved assessment action.");
    }
    return true;
  }
  if (actions.length >= MAX_ACTIONS)
    throw new Error("Too many pending assessment actions.");
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...actions, action]));
  return true;
}

export function failPendingAssessmentAction(key: string) {
  const actions = readPendingAssessmentActions().map((action) =>
    action.key === key ? { ...action, state: "failed" as const } : action,
  );
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(actions));
}

export function forgetPendingAssessmentAction(key: string) {
  const actions = readPendingAssessmentActions().filter(
    (action) => action.key !== key,
  );
  if (actions.length)
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(actions));
  else sessionStorage.removeItem(STORAGE_KEY);
}

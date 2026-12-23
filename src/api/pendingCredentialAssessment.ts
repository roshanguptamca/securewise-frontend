const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY =
  /^u[1-9][0-9]*\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JOURNEYS = new Set([
  "protected-page",
  "cross-user-resource",
  "role-boundary",
  "logout",
  "session-expiration",
  "session-cookie",
]);

export interface PendingCredentialAssessment {
  key: string;
  project: string;
  repository: string;
  mode: "authenticated_api" | "authenticated_browser";
  network: "public" | "private";
  authentication: "with_login" | "both";
  host: string;
  port: number;
  timeout: number;
  rate: number;
  experimental: boolean;
  retest: string;
  journeys: string[];
}

function storageKey(user: string) {
  if (!/^[1-9][0-9]*$/.test(user)) throw new Error("Invalid assessment user.");
  return `securewise:pending-credential-assessment:v1:u${user}`;
}

function valid(
  value: unknown,
  user: string,
): value is PendingCredentialAssessment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const numberIn = (n: unknown, max: number) =>
    typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max;
  return (
    Object.keys(item).length === 13 &&
    typeof item.key === "string" &&
    KEY.test(item.key) &&
    item.key.startsWith(`u${user}.`) &&
    typeof item.project === "string" &&
    UUID.test(item.project) &&
    typeof item.repository === "string" &&
    UUID.test(item.repository) &&
    (item.mode === "authenticated_api" ||
      item.mode === "authenticated_browser") &&
    (item.network === "public" || item.network === "private") &&
    (item.authentication === "with_login" || item.authentication === "both") &&
    (item.mode !== "authenticated_browser" ||
      (item.network === "private" && item.authentication === "with_login")) &&
    typeof item.host === "string" &&
    /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i.test(item.host) &&
    numberIn(item.port, 65535) &&
    numberIn(item.timeout, 900) &&
    numberIn(item.rate, 60) &&
    typeof item.experimental === "boolean" &&
    typeof item.retest === "string" &&
    (item.retest === "" || UUID.test(item.retest)) &&
    Array.isArray(item.journeys) &&
    item.journeys.length <= JOURNEYS.size &&
    item.journeys.every(
      (journey) => typeof journey === "string" && JOURNEYS.has(journey),
    ) &&
    new Set(item.journeys).size === item.journeys.length &&
    (item.mode !== "authenticated_browser" || item.journeys.length > 0)
  );
}

export function readPendingCredentialAssessment(
  user: string,
): PendingCredentialAssessment | null {
  const raw = sessionStorage.getItem(storageKey(user));
  if (raw === null) return null;
  if (raw.length > 4096) throw new Error("Invalid saved assessment.");
  const item: unknown = JSON.parse(raw);
  if (!valid(item, user)) throw new Error("Invalid saved assessment.");
  return item;
}

export function savePendingCredentialAssessment(
  user: string,
  item: PendingCredentialAssessment,
) {
  if (!valid(item, user))
    throw new Error("Assessment recovery configuration is invalid.");
  const existing = readPendingCredentialAssessment(user);
  if (existing && JSON.stringify(existing) !== JSON.stringify(item)) {
    throw new Error(
      "A different assessment is awaiting recovery. Check its status before discarding it.",
    );
  }
  sessionStorage.setItem(storageKey(user), JSON.stringify(item));
}

export function forgetPendingCredentialAssessment(user: string, key: string) {
  const item = readPendingCredentialAssessment(user);
  if (item?.key === key) sessionStorage.removeItem(storageKey(user));
}

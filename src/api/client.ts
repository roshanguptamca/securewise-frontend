import axios from "axios";
import type {
  AxiosError,
  AxiosRequestConfig,
  InternalAxiosRequestConfig,
} from "axios";
import {
  getAssessmentUser,
  isAssessmentSubmission,
  isShutdownResponse,
  reportAssessmentRetryProblem,
  retryAfterShutdown,
  setAssessmentUser,
} from "./assessmentRetry";
import {
  failPendingAssessmentAction,
  forgetPendingAssessmentAction,
  readPendingAssessmentActions,
  rememberPendingAssessmentAction,
} from "./pendingAssessmentActions";

function ensureNonProductionDevelopmentUrl(
  value: string,
  name: string,
): string {
  if (import.meta.env.DEV) {
    const hostname = new URL(value).hostname.toLowerCase().replace(/\.$/, "");
    if (
      [
        "api.guidewisey.com",
        "guidewisey.com",
        "securewise.guidewisey.com",
        "www.guidewisey.com",
      ].includes(hostname)
    ) {
      throw new Error(
        `${name} must point to the ACC backend during local development, not production.`,
      );
    }
  }
  return value;
}

const BASE_URL = ensureNonProductionDevelopmentUrl(
  (import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000").replace(
    /\/$/,
    "",
  ),
  "VITE_API_BASE_URL",
);

const LOGIN_URL = ensureNonProductionDevelopmentUrl(
  import.meta.env.VITE_LOGIN_URL ??
    (import.meta.env.DEV
      ? "http://localhost:3000/login"
      : "https://www.guidewisey.com/login"),
  "VITE_LOGIN_URL",
);

const api = axios.create({
  baseURL: `${BASE_URL}/api`,
  withCredentials: true, // send session cookie (same auth as guidewisey.com)
  headers: { "Content-Type": "application/json" },
});

// ── CSRF helpers ──────────────────────────────────────────────────────────────
// Django's CSRF_COOKIE_DOMAIN is unset, so the csrftoken cookie set by
// api.guidewisey.com is scoped to that exact host and is NOT readable via
// document.cookie on this origin (securewise.guidewisey.com) — it is a
// different (sub)domain as far as cookie visibility from JS goes. Reading
// only document.cookie therefore silently produces an empty CSRF header,
// which the backend rejects with 403. The backend's /accounts/csrf/ endpoint
// (the same one gw-frontend's ensureCSRF() helper uses) also returns the
// token directly in its JSON body for exactly this reason, so we fetch it
// from there instead of relying on a readable cookie.
let cachedCsrfToken = "";
let loginRedirectStarted = false;

// A 429 is a server instruction to stop, not a transient request failure to
// retry. Share the deadline across SecureWise endpoints and browser tabs.
// Only store a timestamp (no user identifiers, credentials or response data).
const RATE_LIMIT_STORAGE_KEY = `securewise:rate-limit-until:${BASE_URL}`;
let rateLimitUntil = 0;

function storedRateLimitUntil(): number {
  try {
    const value = Number(window.localStorage.getItem(RATE_LIMIT_STORAGE_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function isSecureWiseRequest(url?: string): boolean {
  return typeof url === "string" && url.startsWith("/securewise/");
}

function retryDeadline(header: unknown, body: unknown): number {
  const now = Date.now();
  const candidates: number[] = [];
  if (typeof header === "string" || typeof header === "number") {
    const value = String(header).trim();
    if (/^\d+$/.test(value)) {
      candidates.push(now + Number(value) * 1000);
    } else {
      candidates.push(Date.parse(value));
    }
  }
  // Django REST Framework includes this text even if CORS does not expose
  // Retry-After to the frontend.
  const detail =
    typeof body === "object" && body !== null && "detail" in body
      ? body.detail
      : body;
  if (typeof detail === "string") {
    const match = detail.match(/Expected available in (\d+) seconds?\b/i);
    if (match) candidates.push(now + Number(match[1]) * 1000);
  }
  const valid = candidates.filter(
    (candidate) => Number.isSafeInteger(candidate) && candidate >= now,
  );
  return valid.length ? Math.max(...valid) : now + 60_000;
}

class SecureWiseCooldownError extends Error {
  readonly response: { status: number; data: { detail: string } };

  constructor(until: number) {
    const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
    const message = `SecureWise requests paused by the API rate limit. Retry in approximately ${seconds} seconds.`;
    super(message);
    this.name = "SecureWiseCooldownError";
    this.response = { status: 429, data: { detail: message } };
  }
}

function rememberRateLimit(header: unknown, body: unknown): void {
  rateLimitUntil = Math.max(
    rateLimitUntil,
    storedRateLimitUntil(),
    retryDeadline(header, body),
  );
  try {
    window.localStorage.setItem(RATE_LIMIT_STORAGE_KEY, String(rateLimitUntil));
  } catch {
    // Module-level protection still works when storage is disabled.
  }
}

function checkRateLimit(url?: string): void {
  if (!isSecureWiseRequest(url)) return;
  const until = Math.max(rateLimitUntil, storedRateLimitUntil());
  if (until > Date.now()) throw new SecureWiseCooldownError(until);
}

function readCsrfCookie(): string {
  return (
    document.cookie
      .split("; ")
      .find((r) => r.startsWith("csrftoken="))
      ?.split("=")?.[1] ?? ""
  );
}

// Exposed for tests only — resets the module-level cache between test cases.
export function __resetCsrfCacheForTests(): void {
  cachedCsrfToken = "";
  loginRedirectStarted = false;
  rateLimitUntil = 0;
  try {
    window.localStorage.removeItem(RATE_LIMIT_STORAGE_KEY);
  } catch {
    // Storage can be unavailable in the test environment.
  }
}

async function fetchCsrfToken(): Promise<string> {
  try {
    const res = await api.get("/accounts/csrf/");
    cachedCsrfToken = res.data?.csrfToken || readCsrfCookie() || "";
  } catch {
    cachedCsrfToken = readCsrfCookie() || "";
  }
  return cachedCsrfToken;
}

const MUTATING_METHODS = new Set(["post", "put", "patch", "delete"]);
const activeAssessmentRetries = new Set<string>();

function retryAssessmentRequest(
  config: AxiosRequestConfig,
  key: string,
  recoverable: boolean,
) {
  activeAssessmentRetries.add(key);
  return retryAfterShutdown(
    () => api.request(config),
    config.signal,
    recoverable,
  )
    .then((response) => {
      if (recoverable) {
        try {
          forgetPendingAssessmentAction(key);
        } catch {
          reportAssessmentRetryProblem();
        }
      }
      return response;
    })
    .catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        if (recoverable) {
          try {
            failPendingAssessmentAction(key);
          } catch {
            reportAssessmentRetryProblem();
          }
        }
        reportAssessmentRetryProblem();
      }
      throw error;
    })
    .finally(() => activeAssessmentRetries.delete(key));
}

export function resumePendingAssessmentRetries() {
  const user = getAssessmentUser();
  if (!user) return;
  try {
    for (const action of readPendingAssessmentActions()) {
      if (!action.key.startsWith(`u${user}.`)) continue;
      if (action.state === "failed") {
        reportAssessmentRetryProblem();
      } else if (!activeAssessmentRetries.has(action.key)) {
        const config = {
          method: "post",
          url: action.url,
          headers: { "Idempotency-Key": action.key },
          _shutdownRetry: true,
        };
        void retryAssessmentRequest(config, action.key, true).catch(
          () => undefined,
        );
      }
    }
  } catch {
    reportAssessmentRetryProblem();
  }
}

api.interceptors.request.use(async (cfg) => {
  checkRateLimit(cfg.url);
  const method = (cfg.method || "get").toLowerCase();
  if (
    isAssessmentSubmission(method, cfg.url) &&
    !cfg.headers["Idempotency-Key"]
  ) {
    const user = getAssessmentUser();
    cfg.headers["Idempotency-Key"] =
      `${user ? `u${user}.` : ""}${crypto.randomUUID()}`;
  }
  if (MUTATING_METHODS.has(method)) {
    const csrf =
      cachedCsrfToken || readCsrfCookie() || (await fetchCsrfToken());
    if (csrf) cfg.headers["X-CSRFToken"] = csrf;
    checkRateLimit(cfg.url);
  }
  return cfg;
});

api.interceptors.response.use(
  (res) => res,
  async (err: AxiosError) => {
    const config = err.config as
      | (InternalAxiosRequestConfig & {
          _csrfRetry?: boolean;
          _shutdownRetry?: boolean;
        })
      | undefined;
    const status = err.response?.status;
    if (err instanceof SecureWiseCooldownError) return Promise.reject(err);
    if (
      config &&
      !config._shutdownRetry &&
      isAssessmentSubmission(config.method, config.url) &&
      !!getAssessmentUser() &&
      String(config.headers["Idempotency-Key"]).startsWith(
        `u${getAssessmentUser()}.`,
      ) &&
      isShutdownResponse(status, err.response?.data)
    ) {
      config._shutdownRetry = true;
      const key = String(config.headers["Idempotency-Key"]);
      let recoverable = false;
      try {
        recoverable = rememberPendingAssessmentAction(
          config.url,
          key,
          config.data,
        );
      } catch {
        reportAssessmentRetryProblem();
      }
      return retryAssessmentRequest(config, key, recoverable);
    }
    if (status === 429 && isSecureWiseRequest(config?.url)) {
      rememberRateLimit(
        err.response?.headers?.["retry-after"],
        err.response?.data,
      );
      return Promise.reject(err);
    }
    const method = (config?.method || "").toLowerCase();

    // A 403 on a mutating request is very likely a missing/stale CSRF token
    // (see the cross-origin cookie note above, or the cached token simply
    // expired/rotated). Fetch a fresh token directly from the backend and
    // retry exactly once before giving up.
    if (
      status === 403 &&
      config &&
      !config._csrfRetry &&
      MUTATING_METHODS.has(method)
    ) {
      config._csrfRetry = true;
      const csrf = await fetchCsrfToken();
      if (csrf) {
        config.headers = config.headers ?? {};
        config.headers["X-CSRFToken"] = csrf;
        return api.request(config);
      }
    }

    const isAuthenticationCheck = (config?.url || "")
      .replace(/\/+$/, "")
      .endsWith("/accounts/me");
    const responseBody = err.response?.data;
    const authenticationRequired =
      typeof responseBody === "object" &&
      responseBody !== null &&
      "detail" in responseBody &&
      responseBody.detail === "Authentication credentials were not provided.";
    if (
      status === 401 ||
      (status === 403 && (isAuthenticationCheck || authenticationRequired))
    ) {
      setAssessmentUser(null);
      // A logout call failing (even after the CSRF retry above) must never bounce the
      // user to the login screen — AuthContext's own logout() catch/finally handles
      // clearing local state and redirecting to the GuideWisey homepage instead.
      const isLogoutCall = (config?.url || "").includes("/accounts/logout/");
      if (!isLogoutCall && !loginRedirectStarted) {
        // Redirect once: concurrent 401/403 responses (e.g. StrictMode's double
        // effect) would otherwise start competing navigations that can cancel each other.
        loginRedirectStarted = true;
        // Redirect to GuideWisey main portal login, passing return URL
        const returnTo = encodeURIComponent(window.location.href);
        window.location.href = `${LOGIN_URL}?next=${returnTo}`;
      }
    }
    return Promise.reject(err);
  },
);

export { fetchCsrfToken };

// ── Helpers ──────────────────────────────────────────────────────────────────
export const sw = {
  // Dashboard
  dashboard: () => api.get("/securewise/dashboard/summary/"),

  // Organizations
  orgs: {
    list: (page?: number) =>
      page === undefined
        ? api.get("/securewise/organizations/")
        : api.get("/securewise/organizations/", { params: { page } }),
    get: (id: string) => api.get(`/securewise/organizations/${id}/`),
    create: (data: object) => api.post("/securewise/organizations/", data),
    update: (id: string, data: object) =>
      api.patch(`/securewise/organizations/${id}/`, data),
    delete: (id: string) => api.delete(`/securewise/organizations/${id}/`),
  },

  // Members
  members: {
    list: (orgId?: string, page?: number) =>
      api.get("/securewise/memberships/", {
        params: {
          ...(orgId ? { organization: orgId } : {}),
          ...(page === undefined ? {} : { page }),
        },
      }),
    add: (data: object) => api.post("/securewise/memberships/", data),
  },

  // Git Integrations
  gitIntegrations: {
    list: (orgId?: string) =>
      api.get("/securewise/git-integrations/", {
        params: orgId ? { organization: orgId } : {},
      }),
    get: (id: string) => api.get(`/securewise/git-integrations/${id}/`),
    create: (data: object) => api.post("/securewise/git-integrations/", data),
    update: (id: string, data: object) =>
      api.patch(`/securewise/git-integrations/${id}/`, data),
    delete: (id: string) => api.delete(`/securewise/git-integrations/${id}/`),
    test: (id: string) => api.post(`/securewise/git-integrations/${id}/test/`),
    listRepos: (id: string) =>
      api.post(`/securewise/git-integrations/${id}/list-repositories/`),
  },

  githubApp: {
    connect: (organization: string) =>
      api.post("/securewise/github-app/connect/", { organization }),
    installations: () => api.get("/securewise/github-app/installations/"),
    repositories: (installation: string) =>
      api.post("/securewise/github-app/installations/", { installation }),
    selectRepositories: (data: {
      installation: string;
      repository_ids: number[];
      project?: string;
    }) => api.post("/securewise/github-app/repositories/select/", data),
  },

  applicationTargets: {
    list: () => api.get("/securewise/application-targets/"),
    register: (data: {
      project: string;
      url: string;
      verification_method: "dns_txt" | "https_well_known";
    }) => api.post("/securewise/application-targets/", data),
    action: (
      id: string,
      action: "challenge" | "verify" | "revoke-ownership" | "authorize",
      data: object = {},
    ) => api.post(`/securewise/application-targets/${id}/${action}/`, data),
  },

  testingAuthorizations: {
    list: () => api.get("/securewise/testing-authorizations/"),
    revoke: (id: string) =>
      api.post(`/securewise/testing-authorizations/${id}/revoke/`),
  },

  // Projects
  projects: {
    list: (orgId?: string, page?: number) =>
      api.get("/securewise/projects/", {
        params: {
          ...(orgId ? { organization: orgId } : {}),
          ...(page === undefined ? {} : { page }),
        },
      }),
    get: (id: string) => api.get(`/securewise/projects/${id}/`),
    create: (data: object) => api.post("/securewise/projects/", data),
    update: (id: string, data: object) =>
      api.patch(`/securewise/projects/${id}/`, data),
    delete: (id: string) => api.delete(`/securewise/projects/${id}/`),
  },

  // Repositories
  repos: {
    list: (params?: object) => api.get("/securewise/repositories/", { params }),
    get: (id: string) => api.get(`/securewise/repositories/${id}/`),
    create: (data: object) => api.post("/securewise/repositories/", data),
    update: (id: string, data: object) =>
      api.patch(`/securewise/repositories/${id}/`, data),
    delete: (id: string) => api.delete(`/securewise/repositories/${id}/`),
    validate: (data: object) =>
      api.post("/securewise/repositories/validate/", data),
    testAccess: (id: string) =>
      api.post(`/securewise/repositories/${id}/test-access/`),
    discoveryPreview: (id: string) =>
      api.post(`/securewise/repositories/${id}/discovery-preview/`),
  },

  // Scan Policies
  policies: {
    list: (params?: object) =>
      api.get("/securewise/scan-policies/", { params }),
    get: (id: string) => api.get(`/securewise/scan-policies/${id}/`),
    create: (data: object) => api.post("/securewise/scan-policies/", data),
    update: (id: string, data: object) =>
      api.patch(`/securewise/scan-policies/${id}/`, data),
    delete: (id: string) => api.delete(`/securewise/scan-policies/${id}/`),
    setDefault: (id: string) =>
      api.post(`/securewise/scan-policies/${id}/set-default/`),
  },

  policyTemplates: {
    list: () => api.get("/securewise/scan-policy-templates/"),
    createPolicy: (id: string, data: object) =>
      api.post(`/securewise/scan-policy-templates/${id}/create-policy/`, data),
  },

  // Scans
  scans: {
    publicHttpsCheck: (data: { project: string; url: string }) =>
      api.post("/securewise/scans/public-https-check/", data),
    list: (params?: object) => api.get("/securewise/scans/", { params }),
    get: (id: string) => api.get(`/securewise/scans/${id}/`),
    create: (data: object) => api.post("/securewise/scans/", data),
    start: (id: string) => api.post(`/securewise/scans/${id}/start/`),
    retry: (id: string) => api.post(`/securewise/scans/${id}/retry/`),
    cancel: (id: string) => api.post(`/securewise/scans/${id}/cancel/`),
    progress: (id: string) => api.get(`/securewise/scans/${id}/progress/`),
    engineResults: (id: string) =>
      api.get(`/securewise/scans/${id}/engine-results/`),
    workerStatus: () => api.get("/securewise/scans/worker-status/"),
  },

  autopentest: {
    list: (params?: object) =>
      api.get("/securewise/autopentest/sessions/", { params }),
    get: (id: string) => api.get(`/securewise/autopentest/sessions/${id}/`),
    create: (data: object, key?: string) =>
      api.post(
        "/securewise/autopentest/sessions/",
        data,
        key ? { headers: { "Idempotency-Key": key } } : undefined,
      ),
    cancel: (id: string) =>
      api.post(`/securewise/autopentest/sessions/${id}/cancel/`),
    retry: (id: string) =>
      api.post(`/securewise/autopentest/sessions/${id}/retry/`),
    executeApproved: (id: string) =>
      api.post(`/securewise/autopentest/sessions/${id}/execute-approved/`),
    report: (id: string) =>
      api.get(`/securewise/autopentest/sessions/${id}/report/`),
    approveProposal: (id: string) =>
      api.post(`/securewise/autopentest/proposals/${id}/approve/`),
    rejectProposal: (id: string) =>
      api.post(`/securewise/autopentest/proposals/${id}/reject/`),
    updateProposalParameters: (
      id: string,
      safe_parameters: Record<string, unknown>,
    ) =>
      api.patch(`/securewise/autopentest/proposals/${id}/`, {
        safe_parameters,
      }),
  },

  // Findings
  findings: {
    list: (params?: object) => api.get("/securewise/findings/", { params }),
    get: (id: string) => api.get(`/securewise/findings/${id}/`),
    update: (id: string, data: object) =>
      api.patch(`/securewise/findings/${id}/`, data),
    acceptRisk: (id: string, note?: string) =>
      api.post(`/securewise/findings/${id}/accept-risk/`, { note }),
    markFalsePositive: (id: string, note?: string) =>
      api.post(`/securewise/findings/${id}/mark-false-positive/`, { note }),
    createTicket: (id: string) =>
      api.post(`/securewise/findings/${id}/create-ticket/`),
    createPr: (id: string) => api.post(`/securewise/findings/${id}/create-pr/`),
    aiSuggestion: (id: string, force?: boolean) =>
      api.post(
        `/securewise/findings/${id}/ai-suggestion/`,
        {},
        { params: force ? { force: true } : {} },
      ),
  },

  // Reports
  reports: {
    list: (params?: object) => api.get("/securewise/reports/", { params }),
    get: (id: string) => api.get(`/securewise/reports/${id}/`),
    create: (data: object) => api.post("/securewise/reports/", data),
    // Alias for create — supports the richer `report_type` field
    // (owasp_top10, cwe_top25, security_summary, executive_summary,
    // developer_remediation, quality_gate) added alongside `format`.
    generate: (data: object) => api.post("/securewise/reports/", data),
    htmlUrl: (id: string) =>
      `${api.defaults.baseURL}/securewise/reports/${id}/html/`,
    pdfUrl: (id: string) =>
      `${api.defaults.baseURL}/securewise/reports/${id}/pdf/`,
    pdf: (id: string) =>
      api.get(`/securewise/reports/${id}/pdf/`, { responseType: "blob" }),
  },

  // Integrations (external tools)
  integrations: {
    list: (orgId?: string) =>
      api.get("/securewise/integrations/", {
        params: orgId ? { organization: orgId } : {},
      }),
    create: (data: object) => api.post("/securewise/integrations/", data),
    update: (id: string, data: object) =>
      api.patch(`/securewise/integrations/${id}/`, data),
    delete: (id: string) => api.delete(`/securewise/integrations/${id}/`),
  },

  // Audit logs
  auditLogs: {
    list: (orgId?: string) =>
      api.get("/securewise/audit-logs/", {
        params: orgId ? { organization: orgId } : {},
      }),
  },
};

export default api;

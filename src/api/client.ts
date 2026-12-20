import axios from "axios";
import type { AxiosError, InternalAxiosRequestConfig } from "axios";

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

api.interceptors.request.use(async (cfg) => {
  const method = (cfg.method || "get").toLowerCase();
  if (MUTATING_METHODS.has(method)) {
    const csrf =
      cachedCsrfToken || readCsrfCookie() || (await fetchCsrfToken());
    if (csrf) cfg.headers["X-CSRFToken"] = csrf;
  }
  return cfg;
});

api.interceptors.response.use(
  (res) => res,
  async (err: AxiosError) => {
    const config = err.config as
      (InternalAxiosRequestConfig & { _csrfRetry?: boolean }) | undefined;
    const status = err.response?.status;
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
    create: (data: object) =>
      api.post("/securewise/autopentest/sessions/", data),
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

import { useEffect, useState } from "react";
import { sw } from "../../api/client";
import type { Organization, Project } from "../../types";

type PublicCheck = {
  id: string;
  status: string;
  target_url: string;
  error_message?: string;
  scanner_metadata?: {
    public_https_result?: {
      http_status: number;
      tls_certificate_validated: boolean;
      headers_present: Record<string, boolean>;
    };
  };
};

const POLL_INTERVAL_MS = 60_000;
const MAX_POLL_ATTEMPTS = 15;

const pending = (status: string) =>
  ["queued", "worker_claimed", "running"].includes(status);

export default function PublicHttpsCheckPanel({
  organizations,
  projects,
}: {
  organizations: Organization[];
  projects: Project[];
}) {
  const [project, setProject] = useState("");
  const [url, setUrl] = useState("");
  const [check, setCheck] = useState<PublicCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollingStopped, setPollingStopped] = useState(false);

  const id = check?.id;
  const status = check?.status;
  useEffect(() => {
    if (!id || !status || !pending(status) || pollingStopped) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function poll() {
      if (cancelled) return;
      if (document.hidden) {
        timer = setTimeout(poll, POLL_INTERVAL_MS);
        return;
      }
      try {
        const response = await sw.scans.get(id!);
        if (cancelled) return;
        setCheck(response.data);
        if (pending(response.data.status) && ++attempts < MAX_POLL_ATTEMPTS) {
          timer = setTimeout(poll, POLL_INTERVAL_MS);
        } else if (pending(response.data.status)) {
          setPollingStopped(true);
        }
      } catch {
        if (!cancelled) {
          setPollingStopped(true);
          setError("Could not refresh the check. You can try refreshing again after the rate-limit cooldown.");
        }
      }
    }
    timer = setTimeout(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, status, pollingStopped]);

  async function submit() {
    setBusy(true);
    setError("");
    setCheck(null);
    setPollingStopped(false);
    try {
      const response = await sw.scans.publicHttpsCheck({ project, url });
      setCheck(response.data);
    } catch (reason) {
      const detail = (reason as { response?: { data?: { detail?: unknown } } })
        .response?.data?.detail;
      setError(
        typeof detail === "string"
          ? detail
          : "Public HTTPS check unavailable. Check worker readiness.",
      );
    } finally {
      setBusy(false);
    }
  }

  const result = check?.scanner_metadata?.public_https_result;
  return (
    <section className="glass-card mb-4" style={{ padding: "1.25rem" }}>
      <h2 className="text-sm font-semibold mb-2">Public HTTPS security check</h2>
      <p className="text-sm text-muted mb-3">
        No domain verification required. Inspect a public HTTPS homepage's
        certificate validation and response header presence with one
        credential-free HEAD request. No redirects, crawling, or vulnerability
        testing. This is not a penetration test.
      </p>
      <div className="flex gap-2 items-end" style={{ flexWrap: "wrap" }}>
        <label className="form-group" style={{ flex: 1 }}>
          <span className="form-label">Public check project</span>
          <select
            className="form-select"
            value={project}
            onChange={(event) => setProject(event.target.value)}
          >
            <option value="">Select project</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {organizations.find((org) => org.id === item.organization)?.name}
                {" / "}{item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="form-group" style={{ flex: 2 }}>
          <span className="form-label">Public HTTPS origin</span>
          <input
            className="form-input"
            type="url"
            value={url}
            placeholder="https://example.com/"
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <button
          className="btn-primary"
          disabled={busy || !project || !url || !!(check && pending(check.status))}
          onClick={submit}
        >
          Check public website
        </button>
      </div>
      {error && <div role="alert" className="alert alert-error mt-3">{error}</div>}
      {check && (
        <div className="mt-3" aria-live="polite">
          <p className="text-sm">Target: {check.target_url}</p>
          <p className="text-sm">
            {pending(check.status)
              ? "Waiting for protected worker…"
              : check.status === "completed_partial" && result?.tls_certificate_validated
                ? "Public metadata collected (limited coverage)"
                : "Check not completed"}
          </p>
          {check.error_message && <p className="text-sm">{check.error_message}</p>}
          {pollingStopped && pending(check.status) && (
            <button className="btn-secondary mt-2" onClick={() => {
              setError("");
              setPollingStopped(false);
            }}>Resume status updates</button>
          )}
          {result?.tls_certificate_validated && (
            <div className="mt-2">
              <p className="text-sm">HTTPS certificate validated · HTTP {result.http_status}</p>
              <ul className="text-sm">
                {Object.entries(result.headers_present).map(([name, present]) => (
                  <li key={name}>{name}: {present ? "Present" : "Not observed"}</li>
                ))}
              </ul>
              <p className="text-xs text-muted">
                Header presence is observational only, not a vulnerability finding
                or a security guarantee. Credentials and active tests require a
                separately authorized assessment.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

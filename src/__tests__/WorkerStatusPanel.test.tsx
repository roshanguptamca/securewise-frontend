import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { WorkerStatusPanel } from "../pages/autopentest/WorkerStatusPanel";
import { summarizeCapabilities } from "../pages/autopentest/workerCapabilities";
import type { SecureWiseWorkerStatus } from "../types";

const lightweight = {
  worker_available: true,
  docker_ready: false,
  capabilities: ["sast", "sca", "secrets", "iac", "api"],
  worker_profile: "lightweight",
  heartbeat_age_seconds: 4,
  queue: { queued_scans: 0, queued_pentests: 2 },
  autopentest_readiness: {
    worker_available: true,
    worker_supports_passive: false,
    worker_supports_authenticated_api: false,
    worker_supports_authenticated_browser: false,
    encryption_key_compatibility: "not_reported",
    diagnostics: [],
  },
} as unknown as SecureWiseWorkerStatus;

const states = (status?: SecureWiseWorkerStatus) =>
  Object.fromEntries(
    summarizeCapabilities(status).map((item) => [item.key, item.state]),
  );

describe("summarizeCapabilities", () => {
  it("distinguishes missing optional capabilities from worker health", () => {
    expect(states(lightweight)).toEqual({
      code: "ready",
      website: "configuration_required",
      api: "configuration_required",
      browser: "configuration_required",
    });
  });

  it("requires Docker and a matched key for API and browser", () => {
    const full = {
      ...lightweight,
      docker_ready: true,
      capabilities: [
        ...lightweight.capabilities,
        "dast",
        "url_egress_restricted",
      ],
      website_readiness: { ready: true, worker_ready: true, blockers: [] },
      autopentest_readiness: {
        ...lightweight.autopentest_readiness,
        worker_supports_authenticated_api: true,
        worker_supports_authenticated_browser: true,
        encryption_key_compatibility: "matched",
      },
    } as SecureWiseWorkerStatus;
    expect(Object.values(states(full))).toEqual(Array(4).fill("ready"));
    const mismatch = {
      ...full,
      autopentest_readiness: {
        ...full.autopentest_readiness,
        encryption_key_compatibility: "mismatch",
      },
    } as SecureWiseWorkerStatus;
    expect(states(mismatch).api).toBe("degraded");
    expect(states(mismatch).browser).toBe("degraded");
  });

  it("reports unavailable and offline separately", () => {
    expect(Object.values(states(undefined))).toEqual(
      Array(4).fill("unavailable"),
    );
    expect(
      Object.values(states({ ...lightweight, worker_available: false })),
    ).toEqual(Array(4).fill("worker_offline"));
  });

  it("requires ownership and explicit authorization for public website assessments", () => {
    const status = {
      ...lightweight,
      capabilities: ["dast", "url_egress_restricted"],
      website_readiness: {
        ready: false,
        worker_ready: true,
        blockers: [
          { code: "no_verified_target", message: "Verify a website target." },
          { code: "no_active_authorization", message: "Approve testing." },
        ],
      },
    } as SecureWiseWorkerStatus;
    expect(states(status).website).toBe("authorization_required");
    expect(
      summarizeCapabilities(status).find((item) => item.key === "website")
        ?.reason,
    ).toMatch(/Verify ownership/);
  });
});

describe("WorkerStatusPanel", () => {
  it("shows administrator guidance only to administrators", () => {
    const { rerender } = render(
      <WorkerStatusPanel
        status={lightweight}
        unavailable={false}
        isAdmin={false}
      />,
    );
    expect(screen.queryByText(/Administrator guidance/)).toBeNull();
    rerender(
      <WorkerStatusPanel status={lightweight} unavailable={false} isAdmin />,
    );
    expect(screen.getByText(/Administrator guidance/)).toBeInTheDocument();
  });

  it("does not call the worker unhealthy when optional capabilities are missing", () => {
    render(
      <WorkerStatusPanel
        status={lightweight}
        unavailable={false}
        isAdmin={false}
      />,
    );
    expect(screen.getByText(/· online/)).toBeInTheDocument();
    expect(screen.queryByText(/offline/i)).toBeNull();
    expect(screen.getAllByText("CONFIGURATION REQUIRED")).toHaveLength(3);
  });

  it("provides project-scoped links to each configuration section", () => {
    render(
      <WorkerStatusPanel
        status={lightweight}
        unavailable={false}
        isAdmin={false}
        organizationId="org-1"
        projectId="project-1"
      />,
    );

    expect(
      screen.getByRole("link", { name: "Configure repository" }),
    ).toHaveAttribute(
      "href",
      "/repositories?organization=org-1&project=project-1&configure=repository",
    );
    expect(
      screen.getByRole("link", { name: "Configure website" }),
    ).toHaveAttribute(
      "href",
      "/applications?organization=org-1&project=project-1",
    );
    expect(
      screen.getByRole("link", { name: "Configure API testing" }),
    ).toHaveAttribute(
      "href",
      "/autopentest?organization=org-1&project=project-1&configure=api#assessment-wizard",
    );
    expect(
      screen.getByRole("link", { name: "Configure browser testing" }),
    ).toHaveAttribute(
      "href",
      "/autopentest?organization=org-1&project=project-1&configure=browser#assessment-wizard",
    );
  });

  it("explains offline readiness with an explicit worker-offline state", () => {
    render(
      <WorkerStatusPanel
        status={{ ...lightweight, worker_available: false }}
        unavailable={false}
        isAdmin={false}
      />,
    );
    expect(screen.getAllByText("WORKER OFFLINE")).toHaveLength(4);
    expect(screen.getAllByText(/No fresh worker heartbeat/)).toHaveLength(4);
  });
});

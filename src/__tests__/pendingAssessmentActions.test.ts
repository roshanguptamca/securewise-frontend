import { afterEach, describe, expect, it } from "vitest";
import {
  failPendingAssessmentAction,
  readPendingAssessmentActions,
  rememberPendingAssessmentAction,
} from "../api/pendingAssessmentActions";
import {
  forgetPendingCredentialAssessment,
  readPendingCredentialAssessment,
  savePendingCredentialAssessment,
  type PendingCredentialAssessment,
} from "../api/pendingCredentialAssessment";

const url = "/securewise/scans/8be8f9b9-bf81-4876-8a24-afd8cf721d1f/start/";
const key = "u42.fdb10d69-f4bc-403b-b760-d4cd234c76b7";

afterEach(() => sessionStorage.clear());

describe("pending assessment actions", () => {
  it("persists only a body-free action and its idempotency key", () => {
    expect(rememberPendingAssessmentAction(url, key, "{}")).toBe(true);
    expect(readPendingAssessmentActions()).toEqual([
      { url, key, state: "pending" },
    ]);
    failPendingAssessmentAction(key);
    expect(readPendingAssessmentActions()[0].state).toBe("failed");
  });

  describe("pending credential assessment", () => {
    const saved: PendingCredentialAssessment = {
      key,
      project: "8be8f9b9-bf81-4876-8a24-afd8cf721d1f",
      repository: "76c287a9-0195-421a-a43f-7a773996a000",
      mode: "authenticated_browser",
      network: "private",
      authentication: "with_login",
      host: "127.0.0.1",
      port: 8000,
      timeout: 900,
      rate: 30,
      experimental: false,
      retest: "",
      journeys: ["protected-page", "logout"],
    };

    it("stores only the allowlisted configuration for the original user and key", () => {
      savePendingCredentialAssessment("42", saved);
      expect(readPendingCredentialAssessment("42")).toEqual(saved);
      expect(readPendingCredentialAssessment("43")).toBeNull();
      expect(() =>
        savePendingCredentialAssessment("42", { ...saved, rate: 5 }),
      ).toThrow();
      forgetPendingCredentialAssessment(
        "42",
        "u42.00000000-0000-0000-0000-000000000000",
      );
      expect(readPendingCredentialAssessment("42")).toEqual(saved);
      forgetPendingCredentialAssessment("42", key);
      expect(readPendingCredentialAssessment("42")).toBeNull();
    });

    it("rejects secrets, arbitrary free text, and corrupted drafts", () => {
      expect(() =>
        savePendingCredentialAssessment("42", {
          ...saved,
          host: "synthetic-password",
        }),
      ).toThrow();
      expect(() =>
        savePendingCredentialAssessment("42", {
          ...saved,
          journeys: ["synthetic-token"],
        }),
      ).toThrow();
      sessionStorage.setItem(
        "securewise:pending-credential-assessment:v1:u42",
        JSON.stringify({ ...saved, password: "synthetic-password" }),
      );
      expect(() => readPendingCredentialAssessment("42")).toThrow();
    });
  });

  it("never persists credentials or unsupported submission bodies", () => {
    expect(
      rememberPendingAssessmentAction(url, key, '{"token":"synthetic-secret"}'),
    ).toBe(false);
    expect(
      rememberPendingAssessmentAction(
        "/securewise/autopentest/sessions/",
        key,
        undefined,
      ),
    ).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it("fails closed on corrupted or injected storage", () => {
    sessionStorage.setItem(
      "securewise:pending-assessment-actions:v1",
      JSON.stringify([
        { url, key, state: "pending", credentials: "synthetic-secret" },
      ]),
    );
    expect(() => readPendingAssessmentActions()).toThrow();
  });
});

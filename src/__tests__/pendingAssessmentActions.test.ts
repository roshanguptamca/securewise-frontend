import { afterEach, describe, expect, it } from "vitest";
import {
  failPendingAssessmentAction,
  readPendingAssessmentActions,
  rememberPendingAssessmentAction,
} from "../api/pendingAssessmentActions";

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

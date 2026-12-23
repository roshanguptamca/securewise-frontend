import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AssessmentShutdownNotice from "../components/AssessmentShutdownNotice";
import {
  hasAssessmentRetries,
  isAssessmentSubmission,
  retryAfterShutdown,
  setAssessmentUser,
  SHUTDOWN_MESSAGE,
} from "../api/assessmentRetry";

afterEach(() => {
  setAssessmentUser(null);
  vi.useRealTimers();
});

describe("assessment shutdown retry", () => {
  it("retries after 30 seconds, displays the notice, and stops after success", async () => {
    vi.useFakeTimers();
    setAssessmentUser(42);
    const attempt = vi
      .fn()
      .mockRejectedValueOnce({
        response: { status: 503, data: { detail: SHUTDOWN_MESSAGE } },
      })
      .mockResolvedValueOnce("queued");
    render(<AssessmentShutdownNotice />);
    let result!: Promise<string>;
    act(() => {
      result = retryAfterShutdown(attempt);
    });
    expect(screen.getByRole("status")).toHaveTextContent(SHUTDOWN_MESSAGE);
    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(attempt).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(attempt).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await expect(result).resolves.toBe("queued");
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("cancels retries when the authenticated user changes", async () => {
    vi.useFakeTimers();
    setAssessmentUser(42);
    const attempt = vi.fn();
    const result = retryAfterShutdown(attempt);
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    setAssessmentUser(43);
    await rejected;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(attempt).not.toHaveBeenCalled();
    expect(hasAssessmentRetries()).toBe(false);
  });

  it("only identifies assessment submission endpoints", () => {
    expect(isAssessmentSubmission("post", "/securewise/scans/1/start/")).toBe(
      true,
    );
    expect(
      isAssessmentSubmission("post", "/securewise/autopentest/sessions/"),
    ).toBe(true);
    expect(isAssessmentSubmission("post", "/securewise/scans/1/cancel/")).toBe(
      false,
    );
    expect(isAssessmentSubmission("get", "/securewise/scans/")).toBe(false);
  });
});

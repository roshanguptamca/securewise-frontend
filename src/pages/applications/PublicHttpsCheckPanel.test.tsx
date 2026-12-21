import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Organization, Project } from "../../types";
import PublicHttpsCheckPanel from "./PublicHttpsCheckPanel";

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock("../../api/client", () => ({ sw: { scans: { publicHttpsCheck: post, get } } }));

describe("PublicHttpsCheckPanel", () => {
  it("submits only the project and public origin, labels limited coverage", async () => {
    post.mockResolvedValue({
      data: {
        id: "check", status: "completed_partial", target_url: "https://example.com/",
        scanner_metadata: { public_https_result: {
          http_status: 200, tls_certificate_validated: true, headers_present: {
            "strict-transport-security": true, "content-security-policy": false,
          },
        } },
      },
    });
    render(<PublicHttpsCheckPanel
      organizations={[{ id: "o", name: "Org" } as Organization]}
      projects={[{ id: "p", name: "Project", organization: "o" } as Project]}
    />);
    fireEvent.change(screen.getByLabelText("Public check project"), { target: { value: "p" } });
    fireEvent.change(screen.getByLabelText("Public HTTPS origin"), { target: { value: "https://example.com/" } });
    fireEvent.click(screen.getByRole("button", { name: "Check public website" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith({ project: "p", url: "https://example.com/" }));
    expect(await screen.findByText(/Public metadata collected/)).toBeTruthy();
    expect(screen.getByText("content-security-policy: Not observed")).toBeTruthy();
  });

  it("uses a bounded polling interval and does not poll hidden tabs", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    post.mockResolvedValue({
      data: { id: "queued-check", status: "queued", target_url: "https://example.com/" },
    });
    get.mockResolvedValue({
      data: { id: "queued-check", status: "failed", target_url: "https://example.com/" },
    });
    try {
      const view = render(<PublicHttpsCheckPanel
        organizations={[{ id: "o", name: "Org" } as Organization]}
        projects={[{ id: "p", name: "Project", organization: "o" } as Project]}
      />);
      try {
        fireEvent.change(screen.getByLabelText("Public check project"), { target: { value: "p" } });
        fireEvent.change(screen.getByLabelText("Public HTTPS origin"), { target: { value: "https://example.com/" } });
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Check public website" }));
        });
        expect(screen.getByText("Waiting for protected worker…")).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(get).not.toHaveBeenCalled();
        hidden.mockReturnValue(false);
        await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
        expect(get).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        expect(get).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledWith("queued-check");
        expect(screen.getByText("Check not completed")).toBeTruthy();
      } finally {
        view.unmount();
      }
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });
});

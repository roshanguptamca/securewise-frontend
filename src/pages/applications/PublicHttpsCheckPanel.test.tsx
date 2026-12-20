import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Organization, Project } from "../../types";
import PublicHttpsCheckPanel from "./PublicHttpsCheckPanel";

const post = vi.hoisted(() => vi.fn());
vi.mock("../../api/client", () => ({ sw: { scans: { publicHttpsCheck: post } } }));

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
});

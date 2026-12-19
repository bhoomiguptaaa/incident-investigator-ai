// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NavBar } from "@/components/NavBar";

vi.mock("@/lib/auth/server-component-context", () => ({
  getCurrentUser: vi.fn(),
}));
import { getCurrentUser } from "@/lib/auth/server-component-context";

// SignOutButton (rendered when signed in) calls next/navigation's
// useRouter(), which throws outside an app router context -- mock it the
// same way LoginForm.test.tsx/SignupForm.test.tsx do.
const mockUsePathname = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => mockUsePathname(),
}));

beforeEach(() => {
  mockUsePathname.mockReturnValue("/");
});

afterEach(() => {
  cleanup();
  vi.mocked(getCurrentUser).mockReset();
});

describe("NavBar", () => {
  it("shows a Log in link when signed out", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    render(await NavBar());
    expect(screen.getByRole("link", { name: "Log in" })).toBeTruthy();
  });

  it("marks the current route with aria-current=page", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    mockUsePathname.mockReturnValue("/observability");
    render(await NavBar());
    const active = screen.getByRole("link", { name: "Observability" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "About" }).getAttribute("aria-current")).toBeNull();
  });

  it("treats incident detail pages as under the Incidents nav link, not Upload", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: "U1", email: "a@example.com" });
    mockUsePathname.mockReturnValue("/incidents/INC-0001");
    render(await NavBar());
    expect(screen.getByRole("link", { name: "Incidents" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Upload" }).getAttribute("aria-current")).toBeNull();
  });

  it("shows the user's email and a Log out button instead of Log in when signed in", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: "U1", email: "a@example.com" });
    render(await NavBar());
    expect(screen.getByText("a@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
  });

  it("hides the Upload link when signed out and shows it when signed in", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    const { rerender } = render(await NavBar());
    expect(screen.queryByRole("link", { name: "Upload" })).toBeNull();

    vi.mocked(getCurrentUser).mockResolvedValue({ id: "U1", email: "a@example.com" });
    rerender(await NavBar());
    expect(screen.getByRole("link", { name: "Upload" })).toBeTruthy();
  });
});

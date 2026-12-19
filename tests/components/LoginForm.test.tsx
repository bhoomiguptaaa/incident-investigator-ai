// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LoginForm } from "@/components/LoginForm";

const pushMock = vi.fn();
const refreshMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: refreshMock }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  pushMock.mockClear();
  refreshMock.mockClear();
});

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("LoginForm", () => {
  it("submits email and password, then redirects to /incidents on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<LoginForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/incidents"));
    expect(refreshMock).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/login");
    expect(JSON.parse(String(init.body))).toEqual({ email: "a@example.com", password: "password123" });
  });

  it("sets standard email/password autocomplete attributes and placeholders", () => {
    render(<LoginForm />);
    const email = screen.getByLabelText("Email") as HTMLInputElement;
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    expect(email.type).toBe("email");
    expect(email.autocomplete).toBe("email");
    expect(email.placeholder).toBeTruthy();
    expect(password.type).toBe("password");
    expect(password.autocomplete).toBe("current-password");
    expect(password.placeholder).toBeTruthy();
  });

  it("shows the server's error message inside an aria-live=polite region and does not redirect", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "Invalid login credentials" }, 401)));
    const user = userEvent.setup();

    render(<LoginForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    const message = await screen.findByText("Invalid login credentials");
    expect(message.closest('[aria-live="polite"]')).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("toggles password visibility with an accessible aria-label", async () => {
    const user = userEvent.setup();
    render(<LoginForm />);
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    expect(password.type).toBe("password");

    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password.type).toBe("text");

    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password.type).toBe("password");
  });

  it("disables the submit button and shows a spinner while the request is in flight", async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<LoginForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    const pending = screen.getByRole("button", { name: /Logging in/ }) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);

    resolveFetch(jsonResponse({ ok: true }));
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/incidents"));
  });

  it("shows an honest inline message for Forgot password without faking success", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<LoginForm />);
    await user.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(screen.getByText(/Password reset is not available/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides the demo login button by default and shows it when demo mode is enabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<LoginForm />);
    expect(screen.queryByRole("button", { name: "Log in as demo user" })).toBeNull();
    cleanup();

    render(<LoginForm demoEnabled demoEmail="demo@incident-investigator.dev" />);
    expect(screen.getByText("demo@incident-investigator.dev")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Log in as demo user" }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/incidents"));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/demo");
    expect(init.method).toBe("POST");
  });
});

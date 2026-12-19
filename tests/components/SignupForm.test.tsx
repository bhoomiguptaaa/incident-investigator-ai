// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SignupForm } from "@/components/SignupForm";
import { PASSWORD_REQUIREMENTS_TEXT } from "@/lib/auth/password-policy";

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

describe("SignupForm", () => {
  it("submits email and password, then redirects to /incidents on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<SignupForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign up" }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/incidents"));
    expect(refreshMock).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/signup");
    expect(JSON.parse(String(init.body))).toEqual({ email: "a@example.com", password: "password123" });
  });

  it("shows standard attributes and explicit password requirements", () => {
    render(<SignupForm />);
    const email = screen.getByLabelText("Email") as HTMLInputElement;
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    expect(email.type).toBe("email");
    expect(email.autocomplete).toBe("email");
    expect(password.type).toBe("password");
    expect(password.autocomplete).toBe("new-password");
    expect(password.getAttribute("aria-describedby")).toBe("signup-password-requirements");
    expect(screen.getByText(PASSWORD_REQUIREMENTS_TEXT)).toBeTruthy();
  });

  it("rejects a password without mixed character classes before calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<SignupForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "onlyletters");
    await user.click(screen.getByRole("button", { name: "Sign up" }));

    const message = await screen.findByText(PASSWORD_REQUIREMENTS_TEXT, { selector: "p.text-rose-400" });
    expect(message.closest('[aria-live="polite"]')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's error message inside aria-live=polite and does not redirect", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "An account with this email already exists." }, 400)),
    );
    const user = userEvent.setup();

    render(<SignupForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign up" }));

    const message = await screen.findByText("An account with this email already exists.");
    expect(message.closest('[aria-live="polite"]')).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("toggles password visibility with an accessible aria-label", async () => {
    const user = userEvent.setup();
    render(<SignupForm />);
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

    render(<SignupForm />);
    await user.type(screen.getByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign up" }));

    const pending = screen.getByRole("button", { name: /Signing up/ }) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);

    resolveFetch(jsonResponse({ ok: true }));
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/incidents"));
  });
});

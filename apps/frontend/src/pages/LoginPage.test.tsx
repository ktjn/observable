import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import LoginPage from "./LoginPage";
import AuthCallbackPage from "./AuthCallbackPage";

const { mockUseSearch, mockLogin } = vi.hoisted(() => ({
  mockUseSearch: vi.fn((): { error?: string } => ({})),
  mockLogin: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useSearch: mockUseSearch,
  };
});

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    auth: { login: mockLogin },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSearch.mockReturnValue({});
});

describe("LoginPage", () => {
  test("auto-redirects and announces redirecting status when no error param is present", () => {
    render(<LoginPage />);

    expect(mockLogin).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(/Redirecting to sign-in/i);
    expect(screen.getByText(/organization's identity provider/i)).toBeInTheDocument();
  });

  test("renders mapped error alerts without auto-redirecting and allows manual Sign in", () => {
    mockUseSearch.mockReturnValue({ error: "session_expired" });
    const { rerender } = render(<LoginPage />);

    expect(mockLogin).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/session expired/i);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(mockLogin).toHaveBeenCalledTimes(1);

    mockUseSearch.mockReturnValue({ error: "unknown_code" });
    rerender(<LoginPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Sign-in failed/i);
  });
});

describe("AuthCallbackPage", () => {
  test("renders LoadingState status while completing sign-in", () => {
    render(<AuthCallbackPage />);
    expect(screen.getByRole("status")).toHaveTextContent(/Completing sign-in/i);
  });
});

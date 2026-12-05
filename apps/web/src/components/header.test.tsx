// Header tests guard global navigation, theme toggle, route progress, and responsive layout.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Header } from "./header";

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  setTheme: vi.fn(),
  theme: "dark",
  writeAppearancePendingToStorage: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signOut: mocks.signOut,
  },
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: mocks.toast,
}));

vi.mock("@/lib/theme-provider", () => ({
  useTheme: () => ({
    theme: mocks.theme,
    setTheme: mocks.setTheme,
  }),
}));

vi.mock("@/lib/theme-storage", () => ({
  writeAppearancePendingToStorage: mocks.writeAppearancePendingToStorage,
}));

vi.mock("@/i18n/I18nProvider", () => ({
  useI18n: () => ({
    t: (key: string) => {
      const messages: Record<string, string> = {
        "header.logout": "退出登录",
        "header.toggleTheme": "切换主题",
        "nav.calendar": "日历",
        "nav.dashboard": "仪表盘",
        "nav.settings": "设置",
        "nav.statistics": "统计",
        "nav.subscriptions": "订阅",
        "system.openUpdateDialog": "打开系统更新",
      };
      return messages[key] ?? key;
    },
    formatDateTime: (value: string) => value,
  }),
}));

function renderHeader(ui: ReactElement = <Header />) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Header", () => {
  beforeEach(() => {
    mocks.signOut.mockReset();
    mocks.toast.success.mockReset();
    mocks.toast.error.mockReset();
    mocks.setTheme.mockReset();
    mocks.theme = "dark";
    mocks.writeAppearancePendingToStorage.mockReset();
  });

  it("renders the brand title without an in-app version or update trigger", () => {
    renderHeader();

    expect(screen.getByRole("heading", { name: "Renewlet" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开系统更新" })).not.toBeInTheDocument();
  });

  it("keeps the shared progress indicator inside the existing header chrome", () => {
    renderHeader();

    expect(screen.getByTestId("route-progress")).toHaveClass(
      "absolute",
      "bottom-0",
      "h-0.5",
      "pointer-events-none",
      "opacity-0",
    );
    expect(screen.getByTestId("route-progress").firstElementChild).toHaveClass("bg-primary");
  });

  it("keeps the header theme toggle as a local-only preference", async () => {
    const user = userEvent.setup();

    renderHeader();

    await user.click(screen.getByRole("button", { name: "切换主题" }));

    expect(mocks.setTheme).toHaveBeenCalledWith("light");
    expect(mocks.writeAppearancePendingToStorage).not.toHaveBeenCalled();
  });

  it("uses the shared responsive header layout contract", () => {
    renderHeader();

    expect(screen.getByTestId("app-header")).toHaveClass("sticky", "top-0", "z-50", "bg-card/80");
    expect(screen.getByTestId("app-header-inner")).toHaveClass("max-w-7xl", "justify-between", "gap-3");
    expect(screen.getByTestId("app-header-actions")).toHaveClass("min-w-0", "shrink-0", "justify-end");

    const desktopNav = screen.getByTestId("app-header-desktop-nav");
    const mobileNav = screen.getByTestId("app-header-mobile-nav");
    expect(desktopNav).toHaveClass("hidden", "min-w-0", "lg:flex");
    expect(mobileNav).toHaveClass("flex", "border-t", "lg:hidden");

    const subscriptionLink = within(desktopNav).getByRole("link", { name: "订阅" });
    expect(subscriptionLink).toHaveAttribute("title", "订阅");
    expect(subscriptionLink).toHaveClass("h-10", "w-auto", "justify-start", "gap-2", "px-3", "xl:px-4");
    expect(subscriptionLink).not.toHaveClass("lg:w-10", "lg:px-0");
    const subscriptionLabel = within(subscriptionLink).getByText("订阅");
    expect(subscriptionLabel).toHaveClass("whitespace-nowrap");
    expect(subscriptionLabel).not.toHaveClass("sr-only", "xl:not-sr-only");
  });

  it("uses the shared brand mark contract in the header", () => {
    renderHeader();

    const mark = screen.getByTestId("app-header-brand-mark");
    expect(mark).toHaveClass(
      "h-10",
      "w-10",
      "bg-brand-mark",
      "text-brand-mark-foreground",
      "focus-visible:ring-2",
      "focus-visible:ring-ring",
    );
    expect(mark.className).not.toContain("bg-[");
    expect(mark.className).not.toContain("text-[");
  });
});

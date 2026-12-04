// Right-click menu tests: the context menu must mirror the "More" dropdown and stay off on touch layouts.
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MOBILE_OVERLAY_QUERY } from "@/components/ui/mobile-overlay";
import { assertDateOnly } from "@/lib/time/date-only";
import type { Subscription } from "@/types/subscription";
import { SubscriptionCard } from "./subscription-card";

const subscription: Subscription = {
  id: "sub-1",
  name: "Fastmail",
  logo: undefined,
  price: "5",
  currency: "USD",
  billingCycle: "monthly",
  customDays: undefined,
  customCycleUnit: undefined,
  oneTimeTermCount: undefined,
  oneTimeTermUnit: undefined,
  category: "productivity",
  status: "active",
  paymentMethod: undefined,
  startDate: assertDateOnly("2026-01-10"),
  nextBillingDate: assertDateOnly("2099-01-10"),
  autoRenew: false,
  autoCalculateNextBillingDate: true,
  trialEndDate: undefined,
  website: undefined,
  notes: undefined,
  tags: [],
  reminderDays: 7,
  repeatReminderEnabled: false,
  repeatReminderInterval: "1h",
  repeatReminderWindow: "72h",
  extra: {},
  pinned: false,
  publicHidden: false,
};

function renderCard(handlers: {
  onRenew?: (id: string, restoreTarget?: HTMLElement | null) => void;
  onPause?: (id: string, status: "active" | "trial", trigger: HTMLElement | null) => Promise<void>;
} = {}) {
  return render(
    <TooltipProvider delayDuration={0}>
      <SubscriptionCard
        subscription={subscription}
        today="2026-05-18"
        inheritedReminderDays={5}
        categoryByValue={new Map()}
        paymentMethodByValue={new Map()}
        currencyConvert={(amount) => Number(amount)}
        currencyRatesReady={true}
        priceReferenceCurrency={null}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onClone={vi.fn()}
        onTogglePinned={vi.fn()}
        onTogglePublicHidden={vi.fn()}
        onAddToCalendar={vi.fn()}
        onRenew={handlers.onRenew ?? vi.fn()}
        onPause={handlers.onPause ?? vi.fn(() => Promise.resolve())}
      />
    </TooltipProvider>,
  );
}

function menuItemLabels() {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

function openContextMenu() {
  fireEvent.contextMenu(screen.getByTestId("subscription-card"), { clientX: 40, clientY: 40 });
}

function stubMobileOverlay() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === MOBILE_OVERLAY_QUERY,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

describe("SubscriptionCard context menu", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the same actions as the More dropdown on right-click", () => {
    const { unmount } = renderCard();
    const moreButton = screen.getByRole("button", { name: "更多操作" });
    fireEvent.pointerDown(moreButton, { button: 0, ctrlKey: false });
    fireEvent.click(moreButton);
    const dropdownLabels = menuItemLabels();
    unmount();

    renderCard();
    openContextMenu();

    expect(screen.getByRole("menu")).toHaveClass("pointer-events-auto", "w-max", "min-w-40");
    expect(menuItemLabels()).toEqual(dropdownLabels);
    expect(dropdownLabels).toEqual(["编辑", "复制", "添加到日历", "续订", "暂停订阅", "置顶", "从公开页隐藏", "删除"]);
  });

  it("renews from the context menu and restores focus to the More button", () => {
    const onRenew = vi.fn();
    renderCard({ onRenew });

    openContextMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "续订" }));

    expect(onRenew).toHaveBeenCalledWith("sub-1", screen.getByRole("button", { name: "更多操作" }));
  });

  it("pauses from the context menu through the shared pause handler", () => {
    const onPause = vi.fn(() => Promise.resolve());
    renderCard({ onPause });

    openContextMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "暂停订阅" }));

    expect(onPause).toHaveBeenCalledWith("sub-1", "active", screen.getByRole("button", { name: "更多操作" }));
  });

  it("keeps the browser long-press on touch layouts instead of opening the context menu", () => {
    stubMobileOverlay();
    renderCard();

    openContextMenu();

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

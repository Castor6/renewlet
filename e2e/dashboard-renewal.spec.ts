// Dashboard renewal E2E: the dashboard lists subscriptions by renewal date and its card menus
// (More dropdown and right-click) offer the same actions as the subscriptions page, including renew.
import type { Page } from "@playwright/test";
import { subscriptionResponseSchema } from "@renewlet/shared/schemas/subscriptions";
import { advanceBillingDate } from "@renewlet/shared/subscription-renewal";
import { expect, test } from "./support/test";
import { createProductSubscriptionSeed, deleteProductSubscriptionsByName, productApiFetch } from "./support/product-api";
import { subscriptionCard, uniqueE2EName } from "./support/subscriptions";

async function dateOnlyFromLocalToday(page: Page, days: number) {
  return page.evaluate((offset) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }, days);
}

async function seedManualRenewal(page: Page, name: string) {
  // A near due date keeps the seed at the top of the renewal-ordered dashboard list.
  const [startDate, nextBillingDate] = await Promise.all([dateOnlyFromLocalToday(page, -28), dateOnlyFromLocalToday(page, 2)]);
  const id = await createProductSubscriptionSeed(page, { name, price: "12", startDate, nextBillingDate, autoRenew: false });
  return { id, startDate, nextBillingDate };
}

async function readMoreMenuLabels(page: Page, name: string) {
  await subscriptionCard(page, name).getByRole("button", { name: "更多操作" }).click();
  const labels = await page.getByRole("menuitem").allTextContents();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  return labels;
}

test("dashboard card menu matches the subscriptions page menu", async ({ page }, testInfo) => {
  await page.goto("/");
  const name = uniqueE2EName(testInfo, "Dashboard menu parity");
  await seedManualRenewal(page, name);
  try {
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "即将续费/到期" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "近期订阅" })).toHaveCount(0);
    const dashboardLabels = await readMoreMenuLabels(page, name);

    await page.goto("/subscriptions");
    await expect(page.getByRole("heading", { name: "订阅列表" })).toBeVisible();
    const listLabels = await readMoreMenuLabels(page, name);

    expect(dashboardLabels).toEqual(listLabels);
    expect(dashboardLabels).toEqual(expect.arrayContaining(["复制", "续订", "置顶"]));
  } finally {
    await deleteProductSubscriptionsByName(page, [name]);
  }
});

test("renewing early from the dashboard advances the due date by one cycle", async ({ page }, testInfo) => {
  await page.goto("/");
  const name = uniqueE2EName(testInfo, "Dashboard early renewal");
  const seed = await seedManualRenewal(page, name);
  const today = await dateOnlyFromLocalToday(page, 0);
  const expectedNextBillingDate = advanceBillingDate({
    billingCycle: "monthly",
    startDate: seed.startDate,
    nextBillingDate: seed.nextBillingDate,
    autoCalculateNextBillingDate: false,
  }, today, "manual");
  try {
    await page.reload();
    const more = subscriptionCard(page, name).getByRole("button", { name: "更多操作" });
    await more.click();
    await page.getByRole("menuitem", { name: "续订", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `续订「${name}」` });
    await expect(dialog.getByRole("radio", { name: /延续原周期/ })).toBeChecked();
    await dialog.getByRole("button", { name: "确认续订" }).click();
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();

    const result = await productApiFetch(page, `/api/app/subscriptions/${seed.id}`);
    expect(subscriptionResponseSchema.parse(result.json).data.subscription).toMatchObject({
      nextBillingDate: expectedNextBillingDate,
      status: "active",
    });
  } finally {
    await deleteProductSubscriptionsByName(page, [name]);
  }
});

test("right-clicking a subscription card opens its action menu on both pages", async ({ page }, testInfo) => {
  await page.goto("/");
  const name = uniqueE2EName(testInfo, "Card context menu");
  await seedManualRenewal(page, name);
  try {
    for (const path of ["/", "/subscriptions"]) {
      await page.goto(path);
      const card = subscriptionCard(page, name);
      await card.click({ button: "right" });
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem", { name: "续订", exact: true })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
  } finally {
    await deleteProductSubscriptionsByName(page, [name]);
  }
});

import { expect, test } from "@playwright/test";
import { APP_NAME } from "../../src/shared/branding";

test("首次设置页包含私有部署说明", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(APP_NAME);
  await expect(page.getByRole("heading", { name: APP_NAME, exact: true })).toBeVisible();
  await expect(page.getByText("数据保存在你的电脑中")).toBeVisible();
});

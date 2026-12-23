import { expect, test } from "@playwright/test";

test.describe("Public Artist Site (@lilsbd/web) Real-Browser Smoke", () => {
  test("homepage and smart-link routes render cleanly without runtime or server errors", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto("/");
    await expect(page.locator("header").first()).toBeVisible();
    await expect(page.getByText(/LIL SBD/i).first()).toBeVisible();

    await page.goto("/listen/induzaag");
    await expect(page.getByText(/INDUZAAG/i).first()).toBeVisible();

    expect(pageErrors, `Uncaught browser errors: ${pageErrors.join("; ")}`).toEqual([]);
    expect(serverErrors, `HTTP 5xx errors: ${serverErrors.join("; ")}`).toEqual([]);
  });
});

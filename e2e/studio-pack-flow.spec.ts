import { expect, test } from "@playwright/test";
import { createSynthPackClipFixtures } from "./helpers/synth-media";

const E2E_ADMIN_EMAIL = "e2e-owner@lilsbd.com";
const E2E_PASSWORD = "TestPassword123!";

test.describe("Studio Real-Browser E2E — Auth, Multi-Clip Content Pack (Negative Offset) & Navigation", () => {
  test.setTimeout(120_000);

  test("signs up, syncs catalog, uploads 3 videos (clip #3 pre-roll -> negative offset) as Content Pack without validation error, and navigates all Studio sections cleanly", async ({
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

    const fixtures = await createSynthPackClipFixtures();

    try {
      // 1. Sign up via real Better Auth flow on /login (wait for client hydration before clicking tabs)
      await page.goto("/login", { waitUntil: "networkidle" });
      await expect(page.getByText(/Social Autopilot Studio/i).first()).toBeVisible();

      // Switch to Create Account / First-Time Owner Setup tab or toggle
      const nameInput = page.locator('input[autocomplete="nickname"]');
      const createAccountTab = page.getByRole("tab", { name: /Create Account/i });
      if (await createAccountTab.isVisible().catch(() => false)) {
        await expect(async () => {
          await createAccountTab.click();
          await expect(nameInput).toBeVisible({ timeout: 2_000 });
        }).toPass({ timeout: 15_000 });
      } else {
        const firstTimeBtn = page.getByRole("button", { name: /First-time setup\?/i });
        if (await firstTimeBtn.isVisible().catch(() => false)) {
          await firstTimeBtn.click();
          await expect(nameInput).toBeVisible({ timeout: 5_000 });
        }
      }

      if (await nameInput.isVisible().catch(() => false)) {
        await nameInput.fill("LIL SBD E2E");
      }
      await page.locator('input[type="email"]').fill(E2E_ADMIN_EMAIL);
      await page.locator('input[type="password"]').fill(E2E_PASSWORD);
      await page.locator('form button[type="submit"]').click();

      // Wait until authenticated and redirected to /socials
      await page.waitForURL(/\/socials/, { timeout: 25_000 });

      const dismissWalkthroughIfOpen = async () => {
        const skipBtn = page.getByRole("button", { name: /Skip walkthrough/i });
        if (await skipBtn.isVisible({ timeout: 4_000 }).catch(() => false)) {
          await skipBtn.click();
          await expect(skipBtn).toBeHidden({ timeout: 5_000 });
        }
      };

      await dismissWalkthroughIfOpen();

      // 2. Import catalog tracks so INDUZAAG (with local master audio) is available
      await page.goto("/socials/releases?section=tracks", { waitUntil: "networkidle" });
      await dismissWalkthroughIfOpen();
      const syncBtn = page.getByRole("button", { name: /Sync Site Releases/i }).first();
      await expect(syncBtn).toBeVisible({ timeout: 15_000 });
      await syncBtn.click();
      await expect(page.getByText(/INDUZAAG/i).first()).toBeVisible({ timeout: 15_000 });

      // 3. Go back to Create & Review and select INDUZAAG + Content Pack mode
      await page.goto("/socials", { waitUntil: "networkidle" });
      await dismissWalkthroughIfOpen();
      const trackSelect = page.locator("select").first();
      await expect(trackSelect).toBeVisible({ timeout: 15_000 });

      // Pick the INDUZAAG option by label text
      const induzaagValue = await trackSelect.evaluate((el: HTMLSelectElement) => {
        const opt = Array.from(el.options).find((o) => /INDUZAAG/i.test(o.text));
        return opt?.value ?? "";
      });
      expect(induzaagValue).not.toBe("");
      await trackSelect.selectOption(induzaagValue);

      // Select Content Pack output mode
      const packButton = page.getByRole("button", { name: /Content Pack/i }).first();
      await expect(packButton).toBeVisible();
      await packButton.click();

      // Capture inline upload sync response for angle-3-preroll.mp4 to verify it actually produced a negative offset!
      let observedNegativeOffset: number | null = null;
      page.on("response", async (res) => {
        if (
          res.url().includes("/api/socials/upload-oneshot") ||
          res.url().includes("/api/socials/uploads/")
        ) {
          try {
            const json = (await res.json()) as {
              result?: { fileName?: string; sync?: { offsetSec?: number } };
              fileName?: string;
              sync?: { offsetSec?: number };
            };
            const payload = json.result ?? json;
            if (
              payload?.fileName?.includes("angle-3-preroll") &&
              typeof payload?.sync?.offsetSec === "number"
            ) {
              observedNegativeOffset = payload.sync.offsetSec;
            }
          } catch {
            // Ignore non-JSON or empty responses
          }
        }
      });

      // Upload all 3 synthetic clips (including clip #3 with 2.0s pre-roll -> negative offset)
      const fileInput = page.locator('input[type="file"][multiple]').first();
      await fileInput.setInputFiles(fixtures.clipPaths);

      // If Pre-Edit Sync Studio appears (e.g. when verifySyncBeforeEdit or low audio triggers), confirm it
      const confirmPackBtn = page.getByRole("button", { name: /Start Content Pack|Start Edit Anyway/i });
      const queuedToast = page.getByText(/Queued Content Pack:/i);

      await Promise.race([
        confirmPackBtn.waitFor({ state: "visible", timeout: 45_000 }),
        queuedToast.waitFor({ state: "visible", timeout: 45_000 }),
      ]);

      if (await confirmPackBtn.isVisible().catch(() => false)) {
        await confirmPackBtn.click();
      }

      // Assert Content Pack succeeded with ZERO Zod validation error!
      await expect(queuedToast).toBeVisible({ timeout: 25_000 });
      await expect(page.getByText(/too_small|detectedOffsetSec/i)).toHaveCount(0);

      // Verify our fixture truly exercised the negative-offset acoustic sync path
      expect(
        observedNegativeOffset,
        "Expected inline acoustic sync to return a numeric offset for angle-3-preroll.mp4",
      ).not.toBeNull();
      expect(observedNegativeOffset!).toBeLessThan(0);

      // 4. Smoke-check all core Studio navigation routes for runtime / 5xx regressions
      for (const routePath of [
        "/socials/queue",
        "/socials/releases",
        "/socials/vault",
        "/socials/analytics",
        "/socials/settings",
      ]) {
        await page.goto(routePath);
        await expect(page.locator("main, [role='main'], body").first()).toBeVisible();
      }

      expect(pageErrors, `Uncaught browser errors: ${pageErrors.join("; ")}`).toEqual([]);
      expect(serverErrors, `HTTP 5xx errors: ${serverErrors.join("; ")}`).toEqual([]);
    } finally {
      fixtures.cleanup();
    }
  });
});

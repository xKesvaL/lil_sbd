import { expect, test } from "@playwright/test";
import { createSynthPackClipFixtures } from "./helpers/synth-media";

const E2E_ADMIN_EMAIL = "e2e-owner@lilsbd.com";
const E2E_PASSWORD = "TestPassword123!";

test.describe("Studio Real-Browser E2E — Major User Action Paths", () => {
  test.setTimeout(180_000);

  test("uploads 3 realistic 60fps clips (triggering background normalization & negative pre-roll) into a Content Pack, renders to playable videos, verifies Settings->Storage Unused (0), approves to Queue, and verifies Direct Upload", async ({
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

      // 3. Go back to Create & Review and select INDUZAAG + Content Pack (2 videos)
      await page.goto("/socials", { waitUntil: "networkidle" });
      await dismissWalkthroughIfOpen();
      const trackSelect = page.locator("select").first();
      await expect(trackSelect).toBeVisible({ timeout: 15_000 });

      const induzaagValue = await trackSelect.evaluate((el: HTMLSelectElement) => {
        const opt = Array.from(el.options).find((o) => /INDUZAAG/i.test(o.text));
        return opt?.value ?? "";
      });
      expect(induzaagValue).not.toBe("");
      await trackSelect.selectOption(induzaagValue);

      // Select Content Pack mode & pack count = 2 for crisp deterministic E2E render time
      await page.getByRole("button", { name: /Content Pack/i }).first().click();
      const packCount2Btn = page
        .getByRole("group", { name: /Content Pack video count/i })
        .getByRole("button", { name: /^2$/ });
      if (await packCount2Btn.isVisible().catch(() => false)) {
        await packCount2Btn.click();
      }

      // Inspect real upload API responses via Playwright route interception (avoids Chromium inspector cache eviction)
      let observedNegativeOffset: number | null = null;
      let bgNormTriggeredCount = 0;

      await page.route("**/api/socials/upload-oneshot", async (route) => {
        const response = await route.fetch();
        try {
          const json = (await response.json()) as {
            result?: {
              fileName?: string;
              normalizingInBackground?: boolean;
              sync?: { offsetSec?: number };
            };
            fileName?: string;
            normalizingInBackground?: boolean;
            sync?: { offsetSec?: number };
          };
          const payload = json.result ?? json;
          if (payload?.normalizingInBackground === true) {
            bgNormTriggeredCount++;
          }
          if (
            payload?.fileName?.includes("angle-3-60fps-preroll") &&
            typeof payload?.sync?.offsetSec === "number"
          ) {
            observedNegativeOffset = payload.sync.offsetSec;
          }
        } catch {
          // Ignore non-JSON responses
        }
        await route.fulfill({ response });
      });

      // Upload all 3 realistic 60fps .mov clips (all trigger background normalization + clip #3 has -2s pre-roll)
      const fileInput = page.locator('input[type="file"][multiple]').first();
      await fileInput.setInputFiles(fixtures.clipPaths);

      // If Pre-Edit Sync Studio appears, wait briefly so background normalization races ahead, then confirm!
      const confirmPackBtn = page.getByRole("button", {
        name: /Start Content Pack|Start Edit Anyway/i,
      });
      const queuedToast = page.getByText(/Queued Content Pack:/i);

      await Promise.race([
        confirmPackBtn.waitFor({ state: "visible", timeout: 45_000 }),
        queuedToast.waitFor({ state: "visible", timeout: 45_000 }),
      ]);

      if (await confirmPackBtn.isVisible().catch(() => false)) {
        await page.waitForTimeout(1500);
        await confirmPackBtn.click();
      }

      // Assert Content Pack submission succeeded with ZERO validation errors
      await expect(queuedToast).toBeVisible({ timeout: 25_000 });
      await expect(page.getByText(/too_small|detectedOffsetSec/i)).toHaveCount(0);
      await page.unroute("**/api/socials/upload-oneshot");

      // Assert our realistic fixtures genuinely exercised BOTH production bug paths:
      expect(
        observedNegativeOffset,
        "Expected inline acoustic sync to return a numeric offset for angle-3-60fps-preroll.mov",
      ).not.toBeNull();
      expect(observedNegativeOffset!).toBeLessThan(0);
      expect(
        bgNormTriggeredCount,
        "Expected 60fps .mov clips to trigger real server background normalization",
      ).toBeGreaterThanOrEqual(3);

      // 4. WAIT FOR ACTUAL FFMPEG RENDERS TO COMPLETE (not just the queued toast!)
      // Reload/poll Review Inbox until rendered playable <video> appears and Rendering (0) + Failed (0)!
      await expect(async () => {
        await page.goto("/socials", { waitUntil: "networkidle" });
        await expect(page.getByText(/Media file not found/i)).toHaveCount(0);
        await expect(page.getByText(/Render failed/i)).toHaveCount(0);
        const renderedVideos = page.locator('video[src*="/api/socials/media/rendered/"]');
        expect(await renderedVideos.count()).toBeGreaterThanOrEqual(1);
        await expect(page.getByRole("button", { name: /^Rendering \(0\)$/i })).toBeVisible();
        await expect(page.getByRole("button", { name: /^Failed \(0\)$/i })).toBeVisible();
      }).toPass({ timeout: 90_000, intervals: [3_000, 4_000, 5_000] });

      // Verify all 3 angles (including negative-offset Take 3) rendered into the card
      await expect(page.getByText(/3 Angles/i).first()).toBeVisible();
      await expect(page.getByText(/Take 3 @ -0:02/i).first()).toBeVisible();

      // Verify rendered video URL actually serves HTTP 200 (not 404!)
      const firstRenderedSrc = await page
        .locator('video[src*="/api/socials/media/rendered/"]')
        .first()
        .getAttribute("src");
      expect(firstRenderedSrc).toBeTruthy();
      const mediaCheck = await page.request.head(firstRenderedSrc!);
      expect(mediaCheck.status()).toBe(200);

      // 5. Approve a rendered post from Review Inbox -> verify it lands in Autopilot Queue!
      const approveBtn = page.getByRole("button", { name: /Approve for Autopilot/i }).first();
      await expect(approveBtn).toBeVisible({ timeout: 10_000 });
      await approveBtn.click();
      await expect(page.getByText(/Approved! Auto-scheduled/i).first()).toBeVisible({
        timeout: 15_000,
      });

      await page.goto("/socials/queue", { waitUntil: "networkidle" });
      await expect(page.getByText(/INDUZAAG/i).first()).toBeVisible({ timeout: 15_000 });

      // 5b. Verify Post Inspector Datepicker (Popover inside modal Sheet) moves the approved post to next month
      await page.getByRole("button", { name: /Quick edit post inline/i }).first().click();
      await expect(page.getByRole("heading", { name: /Post Inspector/i })).toBeVisible({
        timeout: 10_000,
      });
      await page.getByRole("button", { name: "Scheduled date" }).click();
      const nextMonthPopoverBtn = page.getByRole("button", { name: /Go to the Next Month/i });
      await expect(nextMonthPopoverBtn).toBeVisible({ timeout: 5_000 });
      await nextMonthPopoverBtn.click();
      await page.locator('[data-slot="calendar"] button[data-day]').filter({ hasText: /^15$/ }).first().click();
      await page.getByLabel("Scheduled time").fill("19:30");
      await page.getByRole("button", { name: /Save Changes/i }).click();
      await expect(page.getByText(/Updated & rescheduled/i).first()).toBeVisible({
        timeout: 15_000,
      });
      const viewMonthBtn = page.getByRole("button", { name: /View Month/i }).first();
      if (await viewMonthBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await viewMonthBtn.click();
      }
      await expect(page.locator('[role="gridcell"] [draggable="true"]').first()).toBeVisible({
        timeout: 10_000,
      });

      // 5c. Verify cross-month Drag & Drop via right edge-swipe rail
      const draggablePill = page.locator('[role="gridcell"] [draggable="true"]').first();
      const initialMonthText = await page.locator("section h3").first().innerText();
      await draggablePill.dispatchEvent("dragstart");
      const nextEdgeRail = page.getByTestId("calendar-drag-next-edge");
      await expect(nextEdgeRail).toBeVisible({ timeout: 5_000 });
      await nextEdgeRail.dispatchEvent("dragover");
      await expect(page.locator("section h3").first()).not.toHaveText(initialMonthText, {
        timeout: 5_000,
      });
      await nextEdgeRail.dispatchEvent("dragleave");
      const dropTargetCell = page.locator('[role="gridcell"][data-date]').nth(16);
      await dropTargetCell.dispatchEvent("dragover");
      await dropTargetCell.dispatchEvent("drop");
      await expect(page.getByText(/Rescheduled "/i).first()).toBeVisible({ timeout: 15_000 });

      // 6. Verify Settings -> Storage shows ALL 3 uploaded raw clips as USED and ZERO Unused orphans!
      await page.goto("/socials/settings?section=storage", { waitUntil: "networkidle" });
      await expect(page.getByRole("button", { name: /Unused \(0\)/i })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText(/angle-1-60fps/i).first()).toBeVisible();
      await expect(page.getByText(/angle-2-60fps/i).first()).toBeVisible();
      await expect(page.getByText(/angle-3-60fps-preroll/i).first()).toBeVisible();

      // 7. Major Path — Direct Upload (Creator Brand) with 65fps .mov background normalization
      await page.goto("/socials", { waitUntil: "networkidle" });
      const directTab = page.getByRole("button", { name: /Direct Upload/i }).first();
      if (await directTab.isVisible().catch(() => false)) {
        await directTab.click();
        const directInput = page.locator('input[type="file"]').first();
        await directInput.setInputFiles(fixtures.directClipPath);
        await expect(page.getByText(/Added 1|ready for review|Direct upload/i).first()).toBeVisible(
          { timeout: 30_000 },
        );
      }

      // 8. Smoke-check all remaining Studio routes for runtime / 5xx regressions
      for (const routePath of ["/socials/releases", "/socials/vault", "/socials/analytics"]) {
        await page.goto(routePath, { waitUntil: "networkidle" });
        await expect(page.locator("main, [role='main'], body").first()).toBeVisible();
      }

      expect(pageErrors, `Uncaught browser errors: ${pageErrors.join("; ")}`).toEqual([]);
      expect(serverErrors, `HTTP 5xx errors: ${serverErrors.join("; ")}`).toEqual([]);
    } finally {
      fixtures.cleanup();
    }
  });
});

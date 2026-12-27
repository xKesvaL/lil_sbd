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

    await page.goto("/download");
    await expect(page.getByText(/INDUZAAG/i).first()).toBeVisible();

    // Verify /songs/* audio serving (HEAD + 206 Range + audio content-types) used by
    // both web downloads/player and Studio's remote PUBLIC_SITE_URL fetch.
    const mp3Head = await page.request.head("/songs/induzaag.mp3");
    expect(mp3Head.status()).toBe(200);
    expect(mp3Head.headers()["content-type"]).toContain("audio/mpeg");
    expect(Number(mp3Head.headers()["content-length"])).toBeGreaterThan(100_000);

    const wavRange = await page.request.get("/songs/induzaag.wav", {
      headers: { Range: "bytes=0-1023" },
    });
    expect(wavRange.status()).toBe(206);
    expect(wavRange.headers()["content-type"]).toContain("audio/wav");
    expect(wavRange.headers()["content-range"]).toMatch(/^bytes 0-1023\/\d+$/);
    expect((await wavRange.body()).byteLength).toBe(1024);

    expect(pageErrors, `Uncaught browser errors: ${pageErrors.join("; ")}`).toEqual([]);
    expect(serverErrors, `HTTP 5xx errors: ${serverErrors.join("; ")}`).toEqual([]);
  });
});

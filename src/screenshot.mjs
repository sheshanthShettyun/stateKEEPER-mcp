import puppeteer from "puppeteer";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

export async function takeScreenshot(opts = {}, projectDir) {
  const { url = "http://localhost:3000", fullPage = true, viewport } = opts;

  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });

    const page = await browser.newPage();

    if (viewport) {
      await page.setViewport({
        width: viewport.width ?? 1280,
        height: viewport.height ?? 800,
      });
    } else {
      await page.setViewport({ width: 1280, height: 800 });
    }

    await page.goto(url, { waitUntil: "networkidle2", timeout: 30000 });

    const screenshotsDir = join(projectDir, "screenshots");
    if (!existsSync(screenshotsDir)) mkdirSync(screenshotsDir, { recursive: true });

    const filename = `screenshot-${Date.now()}.png`;
    const filepath = join(screenshotsDir, filename);

    await page.screenshot({ path: filepath, fullPage });

    return { path: filepath, error: null };
  } catch (err) {
    return { path: null, error: err.message };
  } finally {
    if (browser) await browser.close();
  }
}

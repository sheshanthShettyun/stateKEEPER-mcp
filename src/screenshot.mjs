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

    const width = viewport?.width ?? 1440;
    const height = viewport?.height ?? 900;
    await page.setViewport({ width, height, deviceScaleFactor: 2 });

    await page.goto(url, { waitUntil: "networkidle0", timeout: 30000 });
    await new Promise((r) => setTimeout(r, 2000));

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

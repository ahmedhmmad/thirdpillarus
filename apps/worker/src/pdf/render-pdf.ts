import { randomUUID } from 'node:crypto';
import { chromium, type Browser } from 'playwright-core';

export interface RenderPdfOptions {
  timeoutMs?: number;
  footerHtml?: string;
  /** Test hook: receives the launched browser and a marker present on every Chromium command line, so a test can check that no process is left. */
  onBrowser?: (browser: Browser, marker: string) => void;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_FOOTER =
  '<div style="width:100%;font-size:8px;text-align:center;color:#666"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';

/**
 * Renders already-built HTML to an A4 PDF in a throwaway headless Chromium.
 * Isolation: Chromium's own sandbox stays ON (chromiumSandbox), JavaScript is off, and every request except
 * data: and about: is aborted, so the HTML can neither run code nor reach the network. The browser is started per
 * call and always closed in `finally`, including after a timeout.
 */
export async function renderPdf(html: string, opts: RenderPdfOptions = {}): Promise<Buffer> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let browser: Browser | undefined;
  let expired = false;
  const marker = randomUUID();
  let timer: NodeJS.Timeout | undefined;

  const work = (async () => {
    browser = await chromium.launch({
      executablePath: process.env.PDF_CHROMIUM_PATH || undefined,
      chromiumSandbox: true, // Playwright passes --no-sandbox unless this is true
      args: [`--bms-pdf-job=${marker}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--no-first-run'],
    });
    opts.onBrowser?.(browser, marker);
    if (expired) throw new Error('PDF render timed out');
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
    await context.route('**/*', (route) => {
      const url = route.request().url();
      return url.startsWith('data:') || url.startsWith('about:') ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
    return page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: opts.footerHtml ?? DEFAULT_FOOTER,
    });
  })();
  work.catch(() => undefined); // a late rejection after a timeout is already reported by the race below

  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error(`PDF render timed out after ${timeoutMs} ms`)); }, timeoutMs);
    });
    return Buffer.from(await Promise.race([work, timeout]));
  } finally {
    clearTimeout(timer);
    expired = true;
    await browser?.close().catch(() => undefined);
    // If the launch was still in flight at the deadline, wait for it to finish so its browser is closed too.
    await work.catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}

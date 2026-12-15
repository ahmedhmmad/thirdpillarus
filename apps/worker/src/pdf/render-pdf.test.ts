import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright-core';
import { PDFParse } from 'pdf-parse';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderPdf } from './render-pdf';

const text = async (pdf: Buffer) => {
  const p = new PDFParse({ data: new Uint8Array(pdf) });
  try { return (await p.getText()).text; } finally { await p.destroy(); }
};

/** Number of OS processes whose command line carries the marker (Chromium and its helpers). */
function processesWith(marker: string): number {
  const out = process.platform === 'win32'
    ? execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'], { encoding: 'utf8' })
    : execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l.includes(marker)).length;
}
describe('renderPdf', () => {
  it('returns a PDF for Arabic and Latin text, twice in a row', async () => {
    const html = '<html><body><p>مرحبا Hello 123</p></body></html>';
    const a = await renderPdf(html);
    expect(a.subarray(0, 5).toString()).toBe('%PDF-');
    const b = await renderPdf(html);
    expect(b.subarray(0, 5).toString()).toBe('%PDF-');
    expect(await text(b)).toContain('Hello 123');
  });

  it('rejects on timeout and leaves no Chromium process behind', async () => {
    let browser: Browser | undefined;
    let marker = '';
    let alive = 0;
    await expect(renderPdf('<html><body>x</body></html>', { timeoutMs: 50, onBrowser: (b, m) => { browser = b; marker = m; alive = processesWith(m); } })).rejects.toThrow(/timed out/i);
    expect(browser).toBeDefined();
    expect(browser!.isConnected()).toBe(false);
    expect(alive).toBeGreaterThan(0); // the check sees Chromium while it runs
    expect(processesWith(marker)).toBe(0);
  });

  describe('isolation', () => {
    let server: Server;
    let hits: string[] = [];
    let port = 0;
    beforeAll(async () => {
      server = createServer((req, res) => { hits.push(req.url ?? ''); res.end('x'); });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise((r) => server.close(r)));

    it('makes no network request at all', async () => {
      hits = [];
      const pdf = await renderPdf(`<html><head><link rel="stylesheet" href="https://example.com/a.css"></head><body><img src="http://127.0.0.1:${port}/x"><p>ok</p></body></html>`);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(hits).toEqual([]);
    });

    it('does not run scripts', async () => {
      const pdf = await renderPdf(`<html><body><p>KEEP</p><script>document.body.innerHTML='SCRIPTRAN'</script></body></html>`);
      const t = await text(pdf);
      expect(t).toContain('KEEP');
      expect(t).not.toContain('SCRIPTRAN');
    });
  });
});

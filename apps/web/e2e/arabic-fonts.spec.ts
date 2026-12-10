import { expect, test } from '@playwright/test';

const SAMPLE = 'الركيزة الثالثة';

for (const weight of [400, 600, 700]) {
  test(`IBM Plex Sans Arabic ${weight} loads and joins`, async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(
      async ({ weight, sample }) => {
        const face = new FontFace(
          'PlexTest',
          `url(/fonts/ibm-plex-sans-arabic-arabic-${weight}-normal.woff2) format('woff2')`,
          { weight: String(weight) },
        );
        await face.load();
        document.fonts.add(face);
        const spec = `${weight} 32px PlexTest`;
        const width = (text: string) => {
          const s = document.createElement('span');
          s.style.cssText = `font:${spec};position:absolute;white-space:pre;visibility:hidden`;
          s.dir = 'rtl';
          s.textContent = text;
          document.body.append(s);
          const w = s.getBoundingClientRect().width;
          s.remove();
          return w;
        };
        // ZWNJ between every letter breaks joining, forcing isolated forms (wider).
        const broken = [...sample].join('‌');
        return { loaded: document.fonts.check(spec, sample), joined: width(sample), broken: width(broken) };
      },
      { weight, sample: SAMPLE },
    );
    expect(result.loaded).toBe(true);
    expect(result.joined).toBeLessThan(result.broken);
  });
}

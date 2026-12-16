import { fontFaceCss } from './fonts';
import { esc } from './esc';
import { pdfT, type PdfLang } from './pdf-strings';

/**
 * Colours and spacing are plain copies of the design tokens in apps/web/src/styles/tokens.css (the only place raw values
 * live in the web app; a PDF page cannot read CSS variables from the app). Fonts: Oswald headings, League Spartan brand,
 * Source Sans 3 body, IBM Plex Sans Arabic for Arabic text, all embedded by fontFaceCss().
 */
const CSS = `
:root{--navy:#02155A;--cream:#FDF5E8;--gold:#EFD3B0;--brass:#8A5A1F;--ink:#1A1F36;--slate:#4A5068;--surface:#FFFFFF;--tile:#FBF7F0;--tile-line:#EEE5D6;--line:#E6DED0;--line-soft:#F1EADF;--divider:#D9CFBD;--warn-bg:#FBEBD3;--warn-fg:#6E4209;--warn-line:#F0D3A6;--info-bg:#E3E8F7;--info-fg:#02155A;--on-navy-meta:#E6DCCB;--on-navy-line:rgba(253,245,232,0.2);}
*{box-sizing:border-box}
html{font-family:'Source Sans 3','IBM Plex Sans Arabic',sans-serif;color:var(--ink);font-size:11px;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact}
html[lang="ar"]{font-family:'IBM Plex Sans Arabic','Source Sans 3',sans-serif}
body{margin:0;padding:0;background:var(--surface)}
h1,h2,h3{margin:0;font-weight:600;font-family:'Oswald','IBM Plex Sans Arabic',sans-serif}
html[lang="ar"] h1,html[lang="ar"] h2,html[lang="ar"] h3{font-family:'IBM Plex Sans Arabic',sans-serif;font-weight:700}
.head{background:var(--navy);color:var(--cream);padding:14px 16px;border-radius:6px;break-inside:avoid}
.brand{font-family:'League Spartan','IBM Plex Sans Arabic',sans-serif;font-weight:700;font-size:12px;letter-spacing:.06em;color:var(--gold)}
html[lang="ar"] .brand{letter-spacing:0;font-family:'IBM Plex Sans Arabic',sans-serif}
.head h1{font-size:22px;margin-block:4px 6px}
.meta{color:var(--on-navy-meta);font-size:11px;margin:2px 0;overflow-wrap: anywhere}
.ranges{width:100%;border-collapse:collapse;margin-block-start:8px;font-size:10px}
.ranges td,.ranges th{border-block-start:1px solid var(--on-navy-line);padding:3px 6px;text-align:start;color:var(--cream);font-weight:400}
.ranges caption{caption-side:top;text-align:start;color:var(--gold);padding-block-end:2px;font-size:10px}
section{margin-block-start:14px}
.sec-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;border-block-end:2px solid var(--navy);padding-block-end:3px;margin-block-end:8px;break-after:avoid}
.sec-head h2{font-size:15px;color:var(--navy)}
.scope{font-size:10px;color:var(--slate);background:var(--tile);border:1px solid var(--tile-line);border-radius:10px;padding:1px 8px}
.sub{font-size:10px;color:var(--slate);margin-block:8px 4px;font-weight:700}
.tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tile{background:var(--tile);border:1px solid var(--tile-line);border-radius:6px;padding:8px 10px;break-inside:avoid;min-width:0}
.tile .n{font-family:'Oswald','IBM Plex Sans Arabic',sans-serif;font-size:20px;color:var(--navy);font-weight:600;direction:ltr;unicode-bidi:isolate;display:inline-block}
html[lang="ar"] .tile .n{font-family:'IBM Plex Sans Arabic',sans-serif;font-weight:700}
.tile .l{color:var(--slate);font-size:10.5px;overflow-wrap: anywhere}
.tile .s{color:var(--slate);font-size:10px;overflow-wrap: anywhere}
.note{background:var(--warn-bg);border:1px solid var(--warn-line);color:var(--warn-fg);border-radius:6px;padding:6px 10px;margin-block-start:8px;break-inside:avoid;overflow-wrap: anywhere}
table.data{width:100%;border-collapse:collapse;table-layout:auto}
table.data thead{display: table-header-group}
table.data th{background:var(--tile);color:var(--slate);font-size:10px;text-align:start;border-block-end:1px solid var(--divider);padding:4px 6px;font-weight:700}
table.data td{border-block-end:1px solid var(--line-soft);padding:4px 6px;vertical-align:top;text-align:start}
table.data tr{break-inside: avoid}
.num{direction:ltr;unicode-bidi:isolate;text-align:end;white-space:nowrap}
table.data td.num,table.data th.num{text-align:end}
.wrap{overflow-wrap: anywhere;word-break:normal;min-width:0}
.barcell{width:34%;min-width:60px}
.track{width:100%;height:8px;background:var(--line-soft);border-radius:4px;overflow:hidden}
.bar{display:block;height:8px;background:var(--navy);border-radius:4px}
.bars{display:grid;grid-template-columns:minmax(0,1fr);gap:4px}
.brow{display:grid;grid-template-columns:minmax(0,28%) minmax(0,1fr) minmax(0,16%);gap:8px;align-items:center;break-inside:avoid}
.brow .num{text-align:end}
.cols2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px}
.empty{color:var(--slate);padding:6px 0}
.foot{margin-block-start:16px;padding-block-start:6px;border-block-start:1px solid var(--divider);color:var(--slate);font-size:10px;break-inside:avoid}
`;

export const documentShell = (lang: PdfLang, title: string, body: string): string =>
  `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${fontFaceCss()}${CSS}</style></head><body>${body}</body></html>`;

export const footerLine = (lang: PdfLang): string => `<p class="foot">${esc(pdfT(lang, 'footer'))}</p>`;

/** A horizontal bar inside its track; `pct` is clamped to 0 to 100 and never NaN. */
export function bar(pct: number): string {
  const p = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  return `<div class="track"><span class="bar" style="width:${p.toFixed(1)}%"></span></div>`;
}

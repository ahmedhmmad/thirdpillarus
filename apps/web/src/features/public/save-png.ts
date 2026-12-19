import { countryLook } from './country-look';
import { qrMatrix, QUIET_ZONE } from './qr';
import { FAMILY_ID, SCAN, text } from './strings';
import type { PublicCard } from './types';

/** The saved picture is always this wide (a phone screenshot of the card at a readable size). */
export const PNG_WIDTH = 1080;

const NAVY = '#02155A';
const CREAM = '#FDF5E8';
const GOLD = '#EFD3B0';
const META = '#E6DCCB';
const LATIN = "'Source Sans 3', system-ui, sans-serif";
const HEAD = "'League Spartan', 'Helvetica Neue', Arial, sans-serif";
const LABEL = "Oswald, 'Arial Narrow', sans-serif";
const NASKH = "'Noto Naskh Arabic', Tahoma, Arial, serif";

/** Rounded rectangle path (the canvas roundRect is not on every phone yet). */
function round(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function loadLogo(): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = '/brand/card-logo-navy.png';
  await img.decode();
  return img;
}

/**
 * Draws the stable parts of the card: logo, family ID, the holder's names, the country line and the QR with its caption. No
 * distribution, programs, members or photo: the picture stays true for as long as the link is. Returns a PNG that is PNG_WIDTH wide.
 */
export async function renderCardPng(card: PublicCard): Promise<Blob> {
  await Promise.all([
    document.fonts.load('800 64px "League Spartan"'),
    document.fonts.load('600 40px "Source Sans 3"'),
    document.fonts.load('500 30px Oswald'),
    document.fonts.load('700 44px "Noto Naskh Arabic"', 'ابج'),
  ]);
  const logo = await loadLogo();
  const q = qrMatrix(card.qrToken);
  const look = countryLook(card.household.country);
  const total = q.size + 2 * QUIET_ZONE;
  const scale = Math.max(1, Math.floor(560 / total));
  const qrPx = total * scale;

  const margin = 54;
  const padX = 52;
  const cardX = margin;
  const cardW = PNG_WIDTH - 2 * margin;
  const panelW = cardW - 2 * padX;
  const nameEn = card.holder.nameEn ?? '';
  const nameAr = card.holder.nameAr ?? '';

  // vertical plan, top to bottom
  const topY = margin + 44;
  const logoH = 96;
  const namesY = topY + logoH + 60;
  const nameBlockH = (nameEn ? 82 : 0) + (nameAr ? 76 : 0) + 112; // names and two meta lines
  const panelY = namesY + nameBlockH + 20;
  const panelH = 28 + qrPx + 30 + 56 + 62 + 28;
  const cardH = panelY + panelH + 52 - margin;
  const height = cardH + 2 * margin;

  const canvas = document.createElement('canvas');
  canvas.width = PNG_WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, PNG_WIDTH, height);
  ctx.fillStyle = NAVY;
  round(ctx, cardX, margin, cardW, cardH, 56);
  ctx.fill();

  // logo (left) and family ID (right)
  const left = cardX + padX;
  const right = cardX + cardW - padX;
  ctx.drawImage(logo, left, topY, (logo.naturalWidth / logo.naturalHeight) * logoH, logoH);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'right';
  ctx.direction = 'ltr';
  ctx.fillStyle = GOLD;
  ctx.font = `500 34px ${LABEL}`;
  ctx.letterSpacing = '5px';
  ctx.fillText(FAMILY_ID.en.toUpperCase(), right, topY + 28);
  ctx.letterSpacing = '0px';
  ctx.direction = 'rtl';
  ctx.font = `400 36px ${NASKH}`;
  ctx.fillText(FAMILY_ID.ar, right, topY + 72);
  ctx.direction = 'ltr';
  ctx.fillStyle = CREAM;
  ctx.font = `700 52px ui-monospace, Menlo, monospace`;
  ctx.fillText(card.household.refCode ?? '', right, topY + 128);

  // names and country
  ctx.textAlign = 'left';
  let y = namesY;
  if (nameEn) {
    y += 64;
    ctx.fillStyle = CREAM;
    ctx.font = `800 64px ${HEAD}`;
    ctx.fillText(nameEn, left, y);
    y += 18;
  }
  if (nameAr) {
    y += 56;
    ctx.fillStyle = META;
    ctx.direction = 'rtl';
    ctx.textAlign = 'left';
    ctx.font = `400 52px ${NASKH}`;
    ctx.fillText(nameAr, left, y);
    ctx.direction = 'ltr';
    y += 20;
  }
  ctx.fillStyle = META;
  ctx.font = `400 38px ${LATIN}`;
  y += 44;
  ctx.fillText(`${look.line.en} · ${text('en', 'householdOf', { n: card.household.size })}`, left, y);
  ctx.direction = 'rtl';
  ctx.font = `400 40px ${NASKH}`;
  y += 56;
  ctx.fillText(`${look.line.ar} · ${text('ar', 'householdOf', { n: card.household.size })}`, left, y);
  ctx.direction = 'ltr';

  // the QR on its white panel (quiet zone included in the squares), then the bilingual caption
  ctx.fillStyle = '#FFFFFF';
  round(ctx, left, panelY, panelW, panelH, 38);
  ctx.fill();
  const qrX = left + Math.round((panelW - qrPx) / 2);
  const qrY = panelY + 28;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(qrX, qrY, qrPx, qrPx);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < q.size; r++) for (let c = 0; c < q.size; c++) if (q.dark(r, c)) ctx.fillRect(qrX + (c + QUIET_ZONE) * scale, qrY + (r + QUIET_ZONE) * scale, scale, scale);
  ctx.fillStyle = NAVY;
  ctx.textAlign = 'center';
  ctx.font = `600 40px ${LATIN}`;
  ctx.fillText(SCAN.en, left + panelW / 2, qrY + qrPx + 30 + 40);
  ctx.direction = 'rtl';
  ctx.font = `700 44px ${NASKH}`;
  ctx.fillText(SCAN.ar, left + panelW / 2, qrY + qrPx + 30 + 40 + 62);

  return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('png failed'))), 'image/png'));
}

/** Makes the picture and hands it to the browser as a download. */
export async function saveCardPng(card: PublicCard): Promise<void> {
  const blob = await renderCardPng(card);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `family-id-${(card.household.refCode ?? 'card').replace(/[^A-Za-z0-9-]/g, '')}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

import QRCode from 'qrcode';

export interface QrMatrix {
  /** Modules on a side, without the quiet zone. */
  size: number;
  dark(row: number, col: number): boolean;
}

/** The token as a QR (error correction M, like the printed card). The content is the raw token, not a URL. */
export function qrMatrix(text: string): QrMatrix {
  const m = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  return { size: m.size, dark: (r, c) => m.get(r, c) === 1 };
}

/** Quiet zone on every side, in modules (the QR standard asks for four). */
export const QUIET_ZONE = 4;

/** One SVG path of every dark module, in module units (viewBox 0 0 size+8 size+8). */
export function qrPath(q: QrMatrix): string {
  let d = '';
  for (let r = 0; r < q.size; r++) {
    let c = 0;
    while (c < q.size) {
      if (!q.dark(r, c)) { c++; continue; }
      let end = c;
      while (end < q.size && q.dark(r, end)) end++;
      d += `M${c + QUIET_ZONE} ${r + QUIET_ZONE}h${end - c}v1h-${end - c}z`;
      c = end;
    }
  }
  return d;
}

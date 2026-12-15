/**
 * The QR image of a token. The content is the raw token (`tp1.…`), not a URL (plan call 10), so a printed card does not
 * depend on a domain. The library loads on first use and stays out of the starting bundle.
 */
/** Loads the library ahead of the issue request: a chunk that fails to load must not cost freshly issued tokens. */
export const preloadQr = async (): Promise<void> => { await import('qrcode'); };

export async function qrDataUrl(token: string): Promise<string> {
  const { default: QRCode } = await import('qrcode');
  return QRCode.toDataURL(token, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
}

/** The answer of POST /api/public/digital-id (apps/api/src/modules/public). Self-contained: the public page imports nothing from the staff app. */
export interface PublicDistribution {
  name: string;
  date?: string;
  start?: string;
  end?: string;
  location?: { name: string; address: string };
}

export interface PublicCard {
  household: { refCode: string | null; displayName: string; size: number; country: { code: string; nameAr: string; nameEn: string } };
  holder: { name: string; nameAr?: string; nameEn?: string; role: 'head' | 'spouse' | 'representative' };
  members?: Array<{ nameAr?: string; nameEn?: string }>;
  programs?: Array<{ nameAr: string; nameEn: string }>;
  beneficiarySince?: string;
  photoUrl?: string;
  nextDistributions: PublicDistribution[];
  /** What the QR holds: the card's own token (staff scan it). */
  qrToken: string;
}

export type Lang = 'en' | 'ar';

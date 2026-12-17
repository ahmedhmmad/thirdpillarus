# Fonts

The same fonts, subsets and weights the web loads (`apps/web/src/styles/fonts.css`, SIL Open Font License 1.1,
from Fontsource). Flutter cannot load WOFF2, so these are the web's `apps/web/public/fonts/*.woff2` files
decompressed unchanged to TrueType (same glyphs and OpenType features). The Arabic file holds Arabic
letters only; Latin text and digits in Arabic screens fall back to Source Sans 3 (see `lib/theme.dart`).

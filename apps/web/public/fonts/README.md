# Self-hosted fonts

All files are WOFF2 copied unmodified from Fontsource packages (SIL Open Font License 1.1).
Fontsource already subsets by script and preserves OpenType layout features
(verified for Arabic by `src/i18n/fonts.test.ts`: GSUB init, medi, fina, rlig (this font has no liga)).

| Family | Files | Package | Version |
| --- | --- | --- | --- |
| IBM Plex Sans Arabic | arabic 400/600/700 | @fontsource/ibm-plex-sans-arabic | 5.3.1 |
| League Spartan | latin 600/700/800 | @fontsource/league-spartan | 5.3.1 |
| Source Sans 3 | latin 400/600/700 | @fontsource/source-sans-3 | 5.3.2 |
| Oswald | latin 500/600 | @fontsource/oswald | 5.3.1 |
| Noto Naskh Arabic | arabic 400/700 (card text; 600 uses 700) | @fontsource/noto-naskh-arabic | 5.3.1 |

Noto Naskh Arabic is for beneficiary-facing surfaces (the printed card); licence in `noto-naskh-arabic-OFL.txt`.

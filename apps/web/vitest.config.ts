import { defineProject } from 'vitest/config';

export default defineProject({
  // i18next-icu's CommonJS build gets a non-constructor IntlMessageFormat under Node's loader; bundling it through Vite (as the app build does) fixes it.
  test: { name: 'web', environment: 'jsdom', testTimeout: 30_000, include: ['src/**/*.test.{ts,tsx}'], server: { deps: { inline: ['i18next-icu', 'intl-messageformat'] } } },
});

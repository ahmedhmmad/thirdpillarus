import ar from '@bms/shared/src/i18n/ar.json';
import en from '@bms/shared/src/i18n/en.json';
import { registerLanguage } from './i18n';

// The app loads strings on demand; tests create i18n instances synchronously.
registerLanguage('ar', ar);
registerLanguage('en', en);

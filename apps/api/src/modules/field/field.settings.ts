import { fieldSettingsFromEnv } from '../../config';

/** The field app settings (signing key, public key id), injected so services never read process.env. */
export const FIELD_SETTINGS = Symbol('FIELD_SETTINGS');
export const fieldSettingsProvider = { provide: FIELD_SETTINGS, useFactory: () => fieldSettingsFromEnv() };

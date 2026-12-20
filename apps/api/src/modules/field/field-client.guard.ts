import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { uuidSchema } from '@bms/shared';
import { minAppVersionFromEnv } from '../../config';
import type { AuthedRequest } from '../auth/session.guard';
import { DevicesService } from './devices.service';
import { FieldError } from './field.errors';

export const FIELD_MODE_KEY = 'bms:field-mode';
/**
 * `register`: the phone is not registered yet (only the app version is checked).
 * `queue` binds sync and files to the session device. Like `passthrough` for wipe confirmation, a revoked, wiping or outdated phone must still reach them, so the state is
 * left on `req.device` for the handler. Everything else refuses those phones.
 */
export const FieldMode = (mode: 'register' | 'queue' | 'passthrough') => SetMetadata(FIELD_MODE_KEY, mode);

export interface FieldDeviceInfo {
  id: string;
  userId: string;
  revoked: boolean;
  wipe: boolean;
  outdated: boolean;
}
export type FieldRequest = AuthedRequest & { device?: FieldDeviceInfo };

const parse = (v: string): number[] | null => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
/** True when `version` is below `min` (a version that cannot be read counts as below). */
export function versionBelow(version: string, min: string): boolean {
  const a = parse(version);
  const b = parse(min);
  if (!b) return false;
  if (!a) return true;
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  return false;
}

/** Minimum app version, read per request so it can be raised without a code change. */
export const minAppVersion = (): string => minAppVersionFromEnv();

const header = (req: AuthedRequest, name: string): string => {
  const v = req.headers[name];
  return typeof v === 'string' ? v.trim() : '';
};
/** A version the app can send: semver, at most 32 characters (anything else is treated as not sent). */
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const validVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= 32 && SEMVER.test(v);

/** On every /api/field route: the phone says who it is (X-Device-Id) and which app it runs (X-App-Version). Runs after the session guard. */
@Injectable()
export class FieldClientGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(DevicesService) private readonly devices: DevicesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const mode = this.reflector.getAllAndOverride<'register' | 'queue' | 'passthrough' | undefined>(FIELD_MODE_KEY, [context.getHandler(), context.getClass()]);
    const req = context.switchToHttp().getRequest<FieldRequest & { body?: { appVersion?: unknown } }>();
    const sent = header(req, 'x-app-version');
    // The register route may carry the version in its body instead of the header.
    const version = validVersion(sent) ? sent : mode === 'register' && validVersion(req.body?.appVersion) ? req.body.appVersion : null;
    const min = minAppVersion();
    // An app that sends no readable version cannot be trusted to be current.
    const outdated = version === null || versionBelow(version, min);
    const needsUpdate = () => new FieldError('app_update_required', `This version of the app is too old to work with the system. Update the app to version ${min} or later, then try again. Anything already saved on the phone is kept.`, { minVersion: min });

    if (mode === 'register') {
      if (outdated) throw needsUpdate();
      return true;
    }
    const id = header(req, 'x-device-id');
    const notRegistered = () => new FieldError('device_not_registered', 'This phone is not registered for field work. Sign in on the phone while it is online, so it can be registered, then try again.');
    if (!uuidSchema.safeParse(id).success || !req.ctx) throw notRegistered();
    // Queue requests must come from the recording session's phone. The header alone
    // cannot distinguish two devices registered to the same staff member.
    if (mode === 'queue' && (!req.bearer || req.sessionDeviceId !== id)) throw notRegistered();
    const passthrough = mode === 'passthrough' || mode === 'queue';
    // Passthrough routes (sync, files, wipe confirmation) accept a phone without a readable version; the version is then not recorded.
    if (!passthrough && version === null) throw needsUpdate();
    // The state is read for the caller's own phone only: someone else's phone looks the same as an unknown one.
    const state = await this.devices.touch(id, req.ctx.userId, version);
    if (!state) throw notRegistered();
    req.device = { id, userId: state.userId, revoked: state.revoked, wipe: state.wipe, outdated };
    if (passthrough) return true;
    if (state.wipe) throw new FieldError('device_wipe', 'This phone was ordered wiped by an administrator. Its saved data will be deleted once the phone is online. Ask a Country Manager or System Admin if you think this is a mistake.');
    if (state.revoked) throw new FieldError('device_revoked', 'This phone was removed from field work by an administrator, so it cannot download or load anything. Anything already recorded on it can still be sent. Ask a Country Manager or System Admin to restore access or give you another phone.');
    if (outdated) throw needsUpdate();
    return true;
  }
}

import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { FieldDistributionHeaderSchema, PackageChunkSchema, PackageManifestSchema, uuidSchema, type FieldDistributionHeader, type PackageManifest } from '@bms/shared';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { FieldClientGuard, type FieldRequest } from './field-client.guard';
import { FieldError } from './field.errors';
import { field } from './field.openapi';
import { PackageService } from './package.service';

const uuidParam = new ZodPipe(uuidSchema);
const packageOptions = z.object({ hubFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional() }).optional();
const indexParam = new ZodPipe(z.coerce.number().int().min(0).max(100_000));
const guardRefusals = {
  403: 'device_not_registered, device_revoked (the state of the X-Device-Id phone); staff_not_assigned',
  410: 'device_wipe',
  426: 'app_update_required',
};
const lookup = { ...guardRefusals, 404: 'package_not_found', 409: 'package_expired' };

/**
 * The offline package. The country is the x-country-id header, as on the web (a user with distributions in several countries picks one);
 * the permission guard checks it. Every route carries the field guard (the phone is registered, current and not revoked).
 */
@Controller('api')
@UseGuards(FieldClientGuard)
export class PackageController {
  constructor(
    @Inject(PackageService) private readonly packages: PackageService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  /** Country Managers (who hold `approve_overrides`) see held-trust distributions that are not assigned to them. */
  private lead(req: { ctx: RequestCtx }, country: string): Promise<boolean> {
    return this.perms.can(req.ctx.userId, country, 'approve_overrides');
  }

  @Get('field/distributions') @Permission('distributions', 'country')
  @field({ implemented: true, ok: z.object({ items: z.array(FieldDistributionHeaderSchema) }), refusals: guardRefusals })
  async distributions(@Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ items: FieldDistributionHeader[] }> {
    const country = c.toLowerCase();
    return { items: await this.packages.list(req.ctx, country, await this.lead(req, country)) };
  }

  @Post('field/distributions/:id/package') @Permission('distributions', 'country') @HttpCode(201) @Header('Cache-Control', 'no-store')
  @field({ implemented: true, ok: PackageManifestSchema, status: 201, refusals: { ...guardRefusals, 403: guardRefusals[403] + ', hub_registration_denied', 404: 'distribution_not_found', 409: 'distribution_not_downloadable, hub_takeover_needed' } })
  async createPackage(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: FieldRequest & { ctx: RequestCtx },
    @Body(new ZodPipe(packageOptions)) options: z.output<typeof packageOptions>): Promise<PackageManifest> {
    const country = c.toLowerCase();
    // The certificate of a hub lives on its phone, so only a sign-in made on that phone may register it.
    if (options?.hubFingerprint && (!req.bearer || req.sessionDeviceId !== req.device!.id)) {
      throw new FieldError('device_not_registered', 'Only the phone itself can become the hub. Sign in on that phone while it is online, then start the hub there.');
    }
    return this.packages.create(req.ctx, country, id, req.device!.id, await this.lead(req, country), options?.hubFingerprint, await this.perms.can(req.ctx.userId, country, 'assistance_log'));
  }

  /** Chunks and manifests are personal data: never cached. The chunk is sent as the stored text, byte for byte: the manifest's sha256 is over exactly these bytes. */
  @Get('field/packages/:packageId/chunks/:index') @Permission('distributions', 'country') @Header('Cache-Control', 'no-store')
  @field({ implemented: true, ok: PackageChunkSchema, refusals: lookup })
  async packageChunk(
    @Param('packageId', uuidParam) packageId: string, @Param('index', indexParam) index: number, @Req() req: FieldRequest & { ctx: RequestCtx },
  ): Promise<StreamableFile> {
    const text = await this.packages.chunk(req.ctx, packageId, index, req.device!.id);
    return new StreamableFile(Buffer.from(text, 'utf8'), { type: 'application/json; charset=utf-8' });
  }

  @Post('field/packages/:packageId/complete') @Permission('distributions', 'country') @HttpCode(200)
  @field({ implemented: true, body: z.object({}), refusals: lookup })
  async completePackage(@Param('packageId', uuidParam) packageId: string, @Req() req: FieldRequest & { ctx: RequestCtx }): Promise<{ ok: true }> {
    await this.packages.complete(req.ctx, packageId, req.device!.id);
    return { ok: true };
  }
}

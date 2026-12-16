import { Module } from '@nestjs/common';
import { DistributionsModule } from '../distributions/distributions.module';
import { ChangesController } from './changes.controller';
import { ChangesService } from './changes.service';
import { FieldConfigController } from './config.controller';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { FieldClientGuard } from './field-client.guard';
import { fieldSettingsProvider } from './field.settings';
import { FieldStubController } from './field.stub.controller';
import { PackageController } from './package.controller';
import { PackageService } from './package.service';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { PermissionsService } from '../identity/permissions.service';

/** Phase 3c: the field app's API. Task 7 replaces the stub controller's routes with the real ones. */
@Module({ imports: [DistributionsModule], controllers: [DevicesController, PackageController, ChangesController, FieldConfigController, SyncController, FieldStubController],
  providers: [ChangesService, DevicesService, FieldClientGuard, PackageService, PermissionsService, SyncService, fieldSettingsProvider], exports: [DevicesService] })
export class FieldModule {}

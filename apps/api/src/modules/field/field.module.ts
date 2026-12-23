import { Module } from '@nestjs/common';
import { MoneyModule } from '../money/money.module';
import { DistributionsModule } from '../distributions/distributions.module';
import { ChangesController } from './changes.controller';
import { ChangesService } from './changes.service';
import { FieldConfigController } from './config.controller';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { FieldClientGuard } from './field-client.guard';
import { fieldSettingsProvider } from './field.settings';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { PackageController } from './package.controller';
import { PackageService } from './package.service';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { SupervisorPinController } from './supervisor-pin.controller';
import { PermissionsService } from '../identity/permissions.service';

/** Phase 3c: the field app's API. */
@Module({ imports: [DistributionsModule, MoneyModule], controllers: [DevicesController, PackageController, ChangesController, FieldConfigController, SyncController, FilesController, SupervisorPinController],
  providers: [ChangesService, DevicesService, FieldClientGuard, FilesService, PackageService, PermissionsService, SyncService, fieldSettingsProvider], exports: [DevicesService] })
export class FieldModule {}

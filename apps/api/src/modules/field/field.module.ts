import { Module } from '@nestjs/common';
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
import { PermissionsService } from '../identity/permissions.service';

/** Phase 3c: the field app's API. Tasks 5 to 7 replace the stub controller's routes with the real ones. */
@Module({ controllers: [DevicesController, PackageController, ChangesController, FieldConfigController, FieldStubController],
  providers: [ChangesService, DevicesService, FieldClientGuard, PackageService, PermissionsService, fieldSettingsProvider], exports: [DevicesService] })
export class FieldModule {}

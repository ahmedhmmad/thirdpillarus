import { Module } from '@nestjs/common';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { FieldClientGuard } from './field-client.guard';
import { FieldStubController } from './field.stub.controller';

/** Phase 3c: the field app's API. Tasks 3 to 7 replace the stub controller's routes with the real ones. */
@Module({ controllers: [DevicesController, FieldStubController], providers: [DevicesService, FieldClientGuard], exports: [DevicesService] })
export class FieldModule {}

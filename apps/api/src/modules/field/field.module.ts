import { Module } from '@nestjs/common';
import { FieldStubController } from './field.stub.controller';

/** Phase 3c: the field app's API. Tasks 2 to 7 replace the stub controller with the real ones. */
@Module({ controllers: [FieldStubController] })
export class FieldModule {}

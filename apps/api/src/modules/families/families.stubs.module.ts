import { Module } from '@nestjs/common';
import { FamiliesStubsController } from './families.stubs.controller';

/** TEMPORARY (Task 1, deleted in Task 7). */
@Module({ controllers: [FamiliesStubsController] })
export class FamiliesStubsModule {}

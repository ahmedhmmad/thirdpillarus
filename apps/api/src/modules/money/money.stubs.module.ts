import { Module } from '@nestjs/common';
import { MoneyStubsController } from './money.stubs.controller';

/** TEMPORARY (Task 1, deleted in Task 9). */
@Module({ controllers: [MoneyStubsController] })
export class MoneyStubsModule {}

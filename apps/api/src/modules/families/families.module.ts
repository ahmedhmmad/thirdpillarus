import { Module } from '@nestjs/common';
import { ZakatModule } from '../zakat/zakat.module';
import { HouseholdsController } from './households.controller';
import { HouseholdsService } from './households.service';
import { IntakeController } from './intake.controller';
import { IntakeService } from './intake.service';

@Module({ imports: [ZakatModule], controllers: [IntakeController, HouseholdsController], providers: [IntakeService, HouseholdsService], exports: [IntakeService, HouseholdsService] })
export class FamiliesModule {}

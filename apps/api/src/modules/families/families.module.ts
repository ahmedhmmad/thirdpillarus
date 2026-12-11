import { Module } from '@nestjs/common';
import { HouseholdsController } from './households.controller';
import { HouseholdsService } from './households.service';
import { IntakeController } from './intake.controller';
import { IntakeService } from './intake.service';

@Module({ controllers: [IntakeController, HouseholdsController], providers: [IntakeService, HouseholdsService], exports: [IntakeService, HouseholdsService] })
export class FamiliesModule {}

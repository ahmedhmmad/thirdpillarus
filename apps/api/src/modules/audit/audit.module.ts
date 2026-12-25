import { Module } from '@nestjs/common';
import { PermissionsService } from '../identity/permissions.service';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

@Module({ controllers: [AuditController, AlertsController], providers: [AuditService, AlertsService, PermissionsService] })
export class AuditModule {}

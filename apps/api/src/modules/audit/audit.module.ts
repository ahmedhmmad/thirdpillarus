import { Module } from '@nestjs/common';
import { PermissionsService } from '../identity/permissions.service';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

@Module({ controllers: [AuditController], providers: [AuditService, PermissionsService] })
export class AuditModule {}

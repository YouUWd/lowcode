import { Module } from '@nestjs/common';
import { DataChangeLogService } from './data-change-log.service';
import { DataChangeLogController } from './data-change-log.controller';
import { ModulesModule } from '../modules/modules.module';
import { PermissionsModule } from '../permissions/permissions.module';

@Module({
  imports: [ModulesModule, PermissionsModule],
  providers: [DataChangeLogService],
  controllers: [DataChangeLogController],
  exports: [DataChangeLogService],
})
export class DataChangeLogModule {}

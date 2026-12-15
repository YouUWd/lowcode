import { Module } from '@nestjs/common';
import { DocumentVersionService } from './document-version.service';
import { DocumentVersionController } from './document-version.controller';
import { EngineModule } from '../engine/engine.module';
import { ModulesModule } from '../modules/modules.module';
import { DataChangeLogModule } from '../audit/data-change-log.module';
import { PermissionsModule } from '../permissions/permissions.module';

@Module({
  imports: [EngineModule, ModulesModule, DataChangeLogModule, PermissionsModule],
  providers: [DocumentVersionService],
  controllers: [DocumentVersionController],
  exports: [DocumentVersionService],
})
export class DocumentVersionModule {}

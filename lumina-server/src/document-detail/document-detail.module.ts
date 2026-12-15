import { Module } from '@nestjs/common';
import { DataChangeLogModule } from '../audit/data-change-log.module';
import { EngineModule } from '../engine/engine.module';
import { ModulesModule } from '../modules/modules.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { DocumentLogController } from './document-log.controller';
import { DocumentLogService } from './document-log.service';

@Module({
  imports: [DataChangeLogModule, EngineModule, ModulesModule, WorkflowModule],
  controllers: [DocumentLogController],
  providers: [DocumentLogService],
})
export class DocumentDetailModule {}

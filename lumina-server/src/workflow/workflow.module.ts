import { Module } from '@nestjs/common';
import { WorkflowService } from './workflow.service';
import { WorkflowController } from './workflow.controller';
import { IdentityModule } from '../identity/identity.module';
import { EngineModule } from '../engine/engine.module';

@Module({
  imports: [IdentityModule, EngineModule],
  providers: [WorkflowService],
  controllers: [WorkflowController],
  exports: [WorkflowService],
})
export class WorkflowModule {}

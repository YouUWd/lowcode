import { Module } from '@nestjs/common';
import { DocumentVersionService } from './document-version.service';
import { DocumentVersionController } from './document-version.controller';
import { EngineModule } from '../engine/engine.module';
import { ModulesModule } from '../modules/modules.module';

@Module({
  imports: [EngineModule, ModulesModule],
  providers: [DocumentVersionService],
  controllers: [DocumentVersionController],
  exports: [DocumentVersionService],
})
export class DocumentVersionModule {}

import { BadRequestException, Controller, Get, Headers, Param, Query } from '@nestjs/common';
import { DocumentLogService } from './document-log.service';

@Controller('document')
export class DocumentLogController {
  constructor(private readonly logs: DocumentLogService) {}

  @Get(':moduleId/:recordId/logs')
  read(@Param('moduleId') moduleId: string, @Param('recordId') recordId: string,
    @Headers('x-role') role?: string, @Query('version') version?: string) {
    if (version !== undefined && version !== '' && (!/^[1-9][0-9]*$/.test(version) || !Number.isSafeInteger(Number(version)))) {
      throw new BadRequestException('版本号无效');
    }
    return this.logs.read(moduleId, recordId, role || 'viewer', version ? Number(version) : undefined);
  }
}

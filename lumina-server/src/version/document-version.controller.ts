import { Controller, Get, Post, Param, Body, Headers } from '@nestjs/common';
import { DocumentVersionService } from './document-version.service';

/**
 * 单据版本 API：版本历史、版本详情、还原历史版本。
 * 版本即业务表版本行；变更明细与版本元数据存于业务库 sys_document_change。
 * 版本详情走引擎按 (logical_id, version) 查询并按角色脱敏。
 */
@Controller('document')
export class DocumentVersionController {
  constructor(private readonly versionService: DocumentVersionService) {}

  /** GET /api/document/:moduleId/:recordId/versions */
  @Get(':moduleId/:recordId/versions')
  async listVersions(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
  ) {
    return this.versionService.listVersions(moduleId, recordId);
  }

  /** GET /api/document/:moduleId/:recordId/versions/:versionNo */
  @Get(':moduleId/:recordId/versions/:versionNo')
  async getVersion(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Param('versionNo') versionNo: string,
    @Headers('x-role') role?: string,
  ) {
    return this.versionService.getVersion(moduleId, recordId, Number(versionNo), role || 'viewer');
  }

  /** POST /api/document/:moduleId/:recordId/versions/:versionNo/restore */
  @Post(':moduleId/:recordId/versions/:versionNo/restore')
  async restoreVersion(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Param('versionNo') versionNo: string,
    @Body() body: { operator?: string },
    @Headers('x-role') role?: string,
  ) {
    return this.versionService.restoreVersion(moduleId, recordId, Number(versionNo), body?.operator || role || 'admin');
  }
}

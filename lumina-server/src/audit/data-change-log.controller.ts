import { Controller, Get, Param, Headers } from '@nestjs/common';
import { DataChangeLogService } from './data-change-log.service';

/**
 * 数据变更审计 API：字段级完整审计日志 + 基于 status 的汇总日志。
 * 数据源为业务库 data_change_log (只存变更后值)，按 X-Role 脱敏。
 */
@Controller('audit')
export class DataChangeLogController {
  constructor(private readonly changeLogService: DataChangeLogService) {}

  /** GET /api/audit/:moduleId/:recordId/log — 字段级完整审计 (按变更先后) */
  @Get(':moduleId/:recordId/log')
  async getChangeLog(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Headers('x-role') role?: string,
  ) {
    return this.changeLogService.getChangeLog(moduleId, recordId, role || 'viewer');
  }

  /** GET /api/audit/:moduleId/:recordId/status-summary — 基于 status 的汇总日志 */
  @Get(':moduleId/:recordId/status-summary')
  async getStatusSummary(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Headers('x-role') role?: string,
  ) {
    return this.changeLogService.getStatusSummary(moduleId, recordId, role || 'viewer');
  }
}

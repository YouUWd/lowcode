import { Controller, Get, Param, Headers, Query, BadRequestException } from '@nestjs/common';
import { DataChangeLogService } from './data-change-log.service';

/**
 * 数据变更审计 API：字段级完整审计日志 + 基于 status 的汇总日志。
 * 数据源为业务库 data_change_log (只存变更后值)，按 X-Role 脱敏。
 */
@Controller('audit')
export class DataChangeLogController {
  constructor(private readonly changeLogService: DataChangeLogService) {}

  private parseVersion(version?: string): number | undefined {
    if (version === undefined || version === '') return undefined;
    if (!/^[1-9][0-9]*$/.test(version) || !Number.isSafeInteger(Number(version))) throw new BadRequestException('版本号无效');
    return Number(version);
  }

  @Get(':moduleId/:recordId/unresolved-count')
  async getUnresolvedCount(@Param('moduleId') moduleId: string, @Param('recordId') recordId: string) {
    return this.changeLogService.getUnresolvedCount(moduleId, recordId);
  }

  /** GET /api/audit/:moduleId/:recordId/baseline — 版本前值基线，按字段权限脱敏 */
  @Get(':moduleId/:recordId/baseline')
  async getVersionBaseline(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Headers('x-role') role?: string,
    @Query('version') version?: string,
  ) {
    return this.changeLogService.getVersionBaseline(moduleId, recordId, role || 'viewer', this.parseVersion(version));
  }

  /** GET /api/audit/:moduleId/:recordId/log — 字段级完整审计 (按变更先后) */
  @Get(':moduleId/:recordId/log')
  async getChangeLog(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Headers('x-role') role?: string,
    @Query('version') version?: string,
  ) {
    const n = this.parseVersion(version);
    return this.changeLogService.getChangeLog(moduleId, recordId, role || 'viewer', n);
  }

  /** GET /api/audit/:moduleId/:recordId/status-summary — 基于 status 的汇总日志 */
  @Get(':moduleId/:recordId/status-summary')
  async getStatusSummary(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
    @Headers('x-role') role?: string,
    @Query('version') version?: string,
  ) {
    const n = this.parseVersion(version);
    return this.changeLogService.getStatusSummary(moduleId, recordId, role || 'viewer', n);
  }
}

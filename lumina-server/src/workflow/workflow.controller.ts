import { Controller, Post, Put, Body, Get, Param, Query, Headers } from '@nestjs/common';
import { WorkflowService, WorkflowStartPayload, WorkflowTaskPayload, WorkflowProposalPayload, WorkflowConfigPayload } from './workflow.service';

@Controller('workflow')
export class WorkflowController {
  constructor(private readonly workflowService: WorkflowService) {}

  @Get('sync-record/:moduleId/:recordId')
  async getRecordSyncState(@Param('moduleId') moduleId: string, @Param('recordId') recordId: string, @Query('userId') userId?: string) {
    return this.workflowService.getRecordSyncState(moduleId, recordId, userId);
  }

  @Get('sync/:businessNo')
  async getSyncState(@Param('businessNo') businessNo: string) {
    return this.workflowService.getSyncState(businessNo);
  }

  @Post('sync/:businessNo/retry')
  async retrySync(@Param('businessNo') businessNo: string, @Headers('x-role') role?: string) {
    return this.workflowService.retrySync(businessNo, role);
  }

  @Post('start')
  async startProcess(@Body() dto: WorkflowStartPayload) {
    return this.workflowService.startProcess(dto);
  }

  @Post('handle/:businessNo')
  async handleTask(
    @Param('businessNo') businessNo: string,
    @Body() dto: WorkflowTaskPayload,
  ) {
    return this.workflowService.handleTask(businessNo, dto);
  }

  @Post('resubmit/:businessNo')
  async resubmit(@Param('businessNo') businessNo: string, @Body() dto: { taskId: number; userId: string; operator?: string; comment?: string }) {
    return this.workflowService.resubmit(businessNo, dto);
  }

  /** 审批中编辑：当前审批节点相关人员 (有编辑权限) 修改在途表单，待下一节点确认 (不推进节点) */
  @Post('proposal/:businessNo')
  async updateProposal(
    @Param('businessNo') businessNo: string,
    @Body() dto: WorkflowProposalPayload,
  ) {
    return this.workflowService.updateProposal(businessNo, dto);
  }

  @Get('panorama/:businessNo')
  async getPanorama(@Param('businessNo') businessNo: string) {
    return this.workflowService.getWorkflowPanorama(businessNo);
  }

  /** 变更内容对比 (修改前→修改后)，按 X-Role 脱敏 */
  @Get('changes/:businessNo')
  async getChanges(
    @Param('businessNo') businessNo: string,
    @Headers('x-role') role?: string,
  ) {
    return this.workflowService.getChangeSet(businessNo, role || 'viewer');
  }

  /** 流程实例列表；支持按模块/目标单据过滤 (数据中心单据页内嵌审批链使用) */
  @Get('instances')
  async getAllInstances(
    @Query('moduleId') moduleId?: string,
    @Query('targetEntity') targetEntity?: string,
    @Query('targetRecordId') targetRecordId?: string,
  ) {
    return this.workflowService.findAllInstances({ moduleId, targetEntity, targetRecordId });
  }

  /** 单据级审批节点日志 (跨实例汇总 sys_approval_log，供日志抽屉「审批节点」页签) */
  @Get('record-log/:moduleId/:recordId')
  async getRecordLog(
    @Param('moduleId') moduleId: string,
    @Param('recordId') recordId: string,
  ) {
    return this.workflowService.getRecordApprovalLog(moduleId, recordId);
  }

  @Get('tasks/:businessNo')
  async getTasks(@Param('businessNo') businessNo: string) {
    return this.workflowService.getActiveTasks(businessNo);
  }

  /**
   * 读取模块审批链配置 (供设计器加载)
   * GET /api/workflow/config/:moduleId
   */
  @Get('config/:moduleId')
  async getConfig(@Param('moduleId') moduleId: string) {
    return this.workflowService.getModuleConfig(moduleId);
  }

  /**
   * 保存模块审批链配置 (整体替换 + 重新串链)
   * PUT /api/workflow/config/:moduleId
   */
  @Put('config/:moduleId')
  async saveConfig(
    @Param('moduleId') moduleId: string,
    @Body() dto: WorkflowConfigPayload,
  ) {
    return this.workflowService.saveModuleConfig(moduleId, dto.nodes);
  }

  @Post('mock-data-change/:businessNo')
  async mockDataChange(
    @Param('businessNo') businessNo: string,
    @Body() dto: { branchId?: string },
  ) {
    return this.workflowService.mockDataChange(businessNo, dto?.branchId);
  }
}

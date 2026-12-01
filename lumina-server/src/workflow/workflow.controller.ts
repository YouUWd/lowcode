import { Controller, Post, Put, Body, Get, Param } from '@nestjs/common';
import { WorkflowService, WorkflowStartPayload, WorkflowTaskPayload, WorkflowConfigPayload } from './workflow.service';

@Controller('workflow')
export class WorkflowController {
  constructor(private readonly workflowService: WorkflowService) {}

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

  @Get('panorama/:businessNo')
  async getPanorama(@Param('businessNo') businessNo: string) {
    return this.workflowService.getWorkflowPanorama(businessNo);
  }

  @Get('instances')
  async getAllInstances() {
    return this.workflowService.findAllInstances();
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

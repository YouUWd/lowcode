import { Controller, Get, Post, Delete, Param, Headers, Body, NotFoundException, BadRequestException } from '@nestjs/common';
import { EngineService } from './engine.service';
import { ModulesService } from '../modules/modules.service';
import { QueryPayload, SavePayload } from './engine.dto';

@Controller()
export class EngineController {
  constructor(
    private readonly engineService: EngineService,
    private readonly modulesService: ModulesService,
  ) {}

  /**
   * 1. 展示模块关联表及字段信息 (与画布和权限配置交互)
   * GET /api/module/:moduleId/meta
   */
  @Get('module/:moduleId/meta')
  async getModuleMeta(@Param('moduleId') moduleId: string) {
    const meta = await this.modulesService.getModuleMeta(moduleId);
    if (!meta) {
      throw new NotFoundException(`模块不存在: ${moduleId}`);
    }
    return {
      code: 200,
      message: 'success',
      data: meta,
    };
  }

  /**
   * 2. 基于模块的整体列表查询与详情查询
   * POST /api/module/:moduleId/query
   */
  @Post('module/:moduleId/query')
  async queryModuleData(
    @Param('moduleId') moduleId: string,
    @Body() payload: QueryPayload,
    @Headers('X-Role') roleHeader?: string,
  ) {
    const roleCode = roleHeader || 'viewer'; // 默认只读查看员
    try {
      const result = await this.engineService.executeQueryPayload(moduleId, payload, roleCode);
      return {
        code: 200,
        message: 'success',
        data: result,
      };
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException(error instanceof Error ? error.message : '查询异常');
    }
  }

  /**
   * 3. 基于模块的整体更新（新增/修改）
   * POST /api/module/:moduleId/save
   */
  @Post('module/:moduleId/save')
  async saveModuleData(
    @Param('moduleId') moduleId: string,
    @Body() payload: SavePayload,
    @Headers('X-Role') roleHeader?: string,
    @Headers('X-Operator') operatorHeader?: string,
  ) {
    const roleCode = roleHeader || 'viewer';
    if (!payload || !payload.data) {
      throw new BadRequestException('保存的数据不能为空');
    }
    try {
      // X-Role 用于权限校验；X-Operator (数据中心当前人员) 用于审计操作人，缺省回退角色
      const savedId = await this.engineService.saveModuleRecord(moduleId, payload.data, roleCode, operatorHeader);
      return {
        code: 200,
        message: 'success',
        data: savedId,
      };
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException(error instanceof Error ? error.message : '保存异常');
    }
  }

  /**
   * 3.5 查询 N:M 关系右表候选项 (动态表单多选绑定)
   * GET /api/module/:moduleId/relation/:rightTable/options
   */
  @Get('module/:moduleId/relation/:rightTable/options')
  async getRelationOptions(
    @Param('moduleId') moduleId: string,
    @Param('rightTable') rightTable: string,
    @Headers('X-Role') roleHeader?: string,
  ) {
    const roleCode = roleHeader || 'viewer';
    try {
      const options = await this.engineService.getRelationOptions(moduleId, rightTable, roleCode);
      return {
        code: 200,
        message: 'success',
        data: options,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException(error instanceof Error ? error.message : '查询关系候选项异常');
    }
  }

  /** 模块中 N:1/1:1 关联候选项（按列读取权限脱敏） */
  @Get('module/:moduleId/reference/:table/options')
  async getReferenceOptions(@Param('moduleId') moduleId: string, @Param('table') table: string, @Headers('X-Role') role?: string) {
    return { code: 200, message: 'success', data: await this.engineService.getReferenceOptions(moduleId, table, role || 'viewer') };
  }

  /**
   * 4. 级联物理删除
   * DELETE /api/module/:moduleId/:id
   */
  @Delete('module/:moduleId/:id')
  async deleteModuleData(
    @Param('moduleId') moduleId: string,
    @Param('id') id: string,
  ) {
    try {
      await this.engineService.deleteModuleRecord(moduleId, id);
      return {
        code: 200,
        message: 'success',
        data: null,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException(error instanceof Error ? error.message : '删除异常');
    }
  }

}

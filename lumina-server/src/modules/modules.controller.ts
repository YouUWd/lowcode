import { Controller, Get, Post, Put, Delete, Param, Body, NotFoundException, BadRequestException, Query } from '@nestjs/common';
import { ModulesService } from './modules.service';

/**
 * 模块维护 API
 *
 * 模块结构设计 (主表/从表/关联表/字段) 统一由 GET /api/module/:id/meta 提供，
 * 本控制器只负责模块注册与物理表绑定关系的维护。
 */
@Controller('modules')
export class ModulesController {
  constructor(private readonly modulesService: ModulesService) {}

  /**
   * 获取所有模块列表
   * GET /api/modules
   */
  @Get()
  async getAllModules() {
    return this.modulesService.getAllModules();
  }

  /**
   * 推断两张表之间的关联关系
   * GET /api/modules/relations/infer?source=xxx&target=yyy
   */
  @Get('relations/infer')
  async inferRelation(@Query('source') source: string, @Query('target') target: string) {
    if (!source || !target) {
      throw new BadRequestException('source and target are required');
    }
    const relation = await this.modulesService.resolveRelation(source, target);
    if (!relation) {
      throw new NotFoundException(`No relation found between ${source} and ${target}`);
    }
    return relation;
  }

  // ==================== 模块注册接口 ====================

  /**
   * 新增模块
   * POST /api/modules
   */
  @Post()
  async createModule(@Body() moduleData: any) {
    if (!moduleData.id || !moduleData.name) {
      throw new BadRequestException('模块 ID 和名称不能为空');
    }

    await this.modulesService.addModule(moduleData);
    return { success: true, id: moduleData.id };
  }

  /**
   * 更新模块
   * PUT /api/modules/:id
   */
  @Put(':id')
  async updateModule(@Param('id') moduleId: string, @Body() moduleData: any) {
    const existingModule = await this.modulesService.getModuleById(moduleId);
    if (!existingModule) {
      throw new NotFoundException(`Module not found: ${moduleId}`);
    }

    await this.modulesService.updateModule(moduleId, moduleData);
    return { success: true, id: moduleId };
  }

  /**
   * 删除模块
   * DELETE /api/modules/:id
   */
  @Delete(':id')
  async deleteModule(@Param('id') moduleId: string) {
    const existingModule = await this.modulesService.getModuleById(moduleId);
    if (!existingModule) {
      throw new NotFoundException(`Module not found: ${moduleId}`);
    }

    await this.modulesService.deleteModule(moduleId);
    return { success: true, id: moduleId };
  }

  // ==================== 模块物理表绑定接口 ====================

  /**
   * 新增模块关联表绑定
   * POST /api/modules/:id/entities
   */
  @Post(':id/entities')
  async createModuleEntity(@Param('id') moduleId: string, @Body() entityData: any) {
    if (!entityData.name) {
      throw new BadRequestException('关联表名称不能为空');
    }

    const module = await this.modulesService.getModuleById(moduleId);
    if (!module) {
      throw new NotFoundException(`Module not found: ${moduleId}`);
    }

    const tableMetaId = await this.modulesService.addModuleEntity(moduleId, entityData);
    return { success: true, id: tableMetaId };
  }

  /**
   * 同步模块的所有关联表 (保留主表，整体替换其余绑定)
   * PUT /api/modules/:id/entities
   */
  @Put(':id/entities')
  async syncModuleEntities(@Param('id') moduleId: string, @Body() data: { entities: string[] }) {
    const module = await this.modulesService.getModuleById(moduleId);
    if (!module) {
      throw new NotFoundException(`Module not found: ${moduleId}`);
    }

    await this.modulesService.syncModuleEntities(moduleId, data.entities);
    return { success: true };
  }

  /**
   * 删除模块关联表绑定
   * DELETE /api/modules/:id/entities/:entityId (entityId 即 table_meta_id)
   */
  @Delete(':id/entities/:entityId')
  async deleteModuleEntity(
    @Param('id') moduleId: string,
    @Param('entityId') entityId: string,
  ) {
    const module = await this.modulesService.getModuleById(moduleId);
    if (!module) {
      throw new NotFoundException(`Module not found: ${moduleId}`);
    }

    const deleted = await this.modulesService.deleteModuleEntity(moduleId, entityId);
    if (!deleted) {
      throw new NotFoundException(`Entity not found: ${entityId}`);
    }
    return { success: true, id: entityId };
  }
}

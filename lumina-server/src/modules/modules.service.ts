import { Injectable, Inject } from '@nestjs/common';
import { Knex } from 'knex';
import { DatabaseService } from '../database/database.service';
import { BadRequestException } from '@nestjs/common';

export type RelationType = '1:1' | '1:N' | 'N:1';

@Injectable()
export class ModulesService {
  constructor(@Inject('CONFIG_DB') private readonly knex: Knex, private readonly databaseService: DatabaseService) {
    console.log('[模块服务] 服务已创建 (基于全新 ER 元数据)');
  }

  private async prepareBusinessTables(ids: number[]) {
    try { await this.databaseService.ensureBusinessLogicalIds(ids); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : '业务表逻辑身份升级失败'); }
  }

  /**
   * 获取所有模块列表
   */
  async getAllModules() {
    const modules = await this.knex('module_meta').orderBy('created_at');
    console.log(`[模块服务] 查询到 ${modules.length} 个模块`);
    
    const result: any[] = [];
    for (const m of modules) {
      const tables = await this.knex('module_table_meta')
        .join('table_meta', 'module_table_meta.table_meta_id', 'table_meta.id')
        .where('module_table_meta.module_id', m.id)
        .orderBy('module_table_meta.sort_order', 'asc')
        .select('table_meta.*');

      const primaryTable = tables[0];
      const count = Math.max(0, tables.length - 1);

      result.push({
        id: m.id,
        name: m.name,
        desc: m.description,
        entity: primaryTable ? primaryTable.table_name : '未知主表',
        count: count,
        active: true,
      });
    }
    return result;
  }

  /**
   * 按 ID 读取模块基础记录 (轻量存在性校验，供模块维护接口使用)
   */
  async getModuleById(id: string): Promise<any | null> {
    const row = await this.knex('module_meta').where('id', id).first();
    return row || null;
  }

  /**
   * 获取模块元数据设计结构 (优化关联表及字段信息展示)
   */
  async getModuleMeta(id: string): Promise<any> {
    const dbModule = await this.knex('module_meta').where('id', id).first();
    if (!dbModule) return null;

    const moduleTables = await this.knex('module_table_meta')
      .join('table_meta', 'module_table_meta.table_meta_id', 'table_meta.id')
      .where('module_table_meta.module_id', id)
      .orderBy('module_table_meta.sort_order', 'asc')
      .select('table_meta.*');



    if (moduleTables.length > 0) {
      const sourceIds = [...new Set(moduleTables.map((t: any) => t.datasource_id))];
      const sources = await this.knex('datasource_meta').whereIn('id', sourceIds);
      if (sources.length !== sourceIds.length || sources.some((s: any) => s.schema_name !== 'business.db')) {
        throw new BadRequestException('该模块包含当前引擎不支持的数据源，不能使用本地业务库代查');
      }
    }
    if (moduleTables.length === 0) {
      return {
        id: dbModule.id,
        name: dbModule.name,
        description: dbModule.description,
        mainTable: null,
        subTables: [],
        joinTables: [],
        relations: []
      };
    }

    const mainTableMeta = moduleTables[0];
    const otherTablesMeta = moduleTables.slice(1);

    const getFieldsForTable = async (tableId: number) => {
      const fields = await this.knex('field_meta')
        .where('table_meta_id', tableId)
        .orderBy('id', 'asc');
      return fields.map(f => ({
        id: f.id,
        columnName: f.column_name,
        label: f.label || f.column_name,
        dataType: f.data_type,
        required: !!f.is_required,
        queryOp: f.column_name === 'id' ? 'EQ' : (f.data_type === 'STRING' ? 'LIKE' : 'EQ')
      }));
    };

    // 平台约定：表的显示字段 = 第一个 STRING 型业务列 (排除主键/外键/时间戳)，
    // 无则回退主键 id。供关系候选项标签、中间表外键显示名统一使用，
    // 前端不再硬编码具体列名 (如 name)。
    const pickDisplayField = (fields: any[]): string => {
      const biz = fields.find(f =>
        f.dataType === 'STRING' &&
        f.columnName !== 'id' &&
        !f.columnName.endsWith('_id') &&
        f.columnName !== 'created_at' &&
        f.columnName !== 'updated_at'
      );
      return biz ? biz.columnName : 'id';
    };

    // 明细抽屉应罗列的业务列 (排除系统列)；若过滤后为空则回退全部字段。
    const pickDetailFields = (fields: any[]): string[] => {
      const biz = fields
        .filter(f =>
          f.columnName !== 'id' &&
          !f.columnName.endsWith('_id') &&
          f.columnName !== 'created_at' &&
          f.columnName !== 'updated_at'
        )
        .map(f => f.columnName);
      return biz.length ? biz : fields.map(f => f.columnName);
    };

    const mainTableFields = await getFieldsForTable(mainTableMeta.id);
    const mainTable = {
      id: mainTableMeta.id,
      tableName: mainTableMeta.table_name,
      isVersioned: Number(mainTableMeta.is_versioned) === 1,
      tableNameLabel: mainTableMeta.display_name || mainTableMeta.table_name,
      queryType: 'MAIN',
      joinType: null,
      joinOn: null,
      foreignKey: null,
      fields: mainTableFields
    };

    const subTables: any[] = [];
    const joinTables: any[] = [];
    const relations: any[] = [];


    // 区分 SUB 和 JOIN 表
    for (const otherTable of otherTablesMeta) {
      const relInfo = await this.resolveRelation(mainTableMeta.table_name, otherTable.table_name);
      if (relInfo) {
        if (relInfo.relationType === '1:N') {
          const fields = await getFieldsForTable(otherTable.id);
          subTables.push({
            id: otherTable.id,
            tableName: otherTable.table_name,
            tableNameLabel: otherTable.display_name || otherTable.table_name,
            queryType: 'SUB',
            joinType: null,
            joinOn: null,
            foreignKey: relInfo.right,
            // 平台语义标注：普通 1:N 子表可直接编辑，抽屉罗列业务列。
            // 若随后被检出为 N:M 中间表，会在下方覆写为只读。
            isJunction: false,
            junctionFor: null,
            editable: true,
            detailFields: pickDetailFields(fields),
            fields: fields
          });
        } else if (relInfo.relationType === 'N:1' || relInfo.relationType === '1:1') {
          const fields = await getFieldsForTable(otherTable.id);
          joinTables.push({
            id: otherTable.id,
            tableName: otherTable.table_name,
            tableNameLabel: otherTable.display_name || otherTable.table_name,
            queryType: 'JOIN',
            joinType: 'LEFT',
            joinOn: `${mainTableMeta.table_name}.${relInfo.left} = ${otherTable.table_name}.${relInfo.right}`,
            sourceField: relInfo.left,
            targetField: relInfo.right,
            displayField: pickDisplayField(fields),
            foreignKey: null,
            fields: fields
          });
        }
      }
    }

    // 探测 N:M 关系并提取
    for (const junctionMeta of otherTablesMeta) {
      const leftRel = await this.resolveRelation(mainTableMeta.table_name, junctionMeta.table_name);
      if (leftRel && leftRel.relationType === '1:N') {
        for (const rightMeta of otherTablesMeta) {
          if (rightMeta.id === junctionMeta.id) continue;
          const rightRel = await this.resolveRelation(rightMeta.table_name, junctionMeta.table_name);
          if (rightRel && rightRel.relationType === '1:N') {
              const rightFields = await getFieldsForTable(rightMeta.id);
              relations.push({
                id: rightMeta.id,
                name: rightMeta.table_name,
                rightTableLabel: rightMeta.display_name || rightMeta.table_name,
                leftTable: mainTableMeta.table_name,
                rightTable: rightMeta.table_name,
                junctionTable: junctionMeta.table_name,
                leftFk: leftRel.right,
                rightFk: rightRel.right,
                leftJoinColumn: leftRel.left,
                rightJoinColumn: rightRel.left,
                junctionId: junctionMeta.id,
                // 平台解析的显示字段：前端据此从真实数据行读取候选项/关联标签，
                // 不在数据里掺合成字段，也不硬编码列名。
                displayField: pickDisplayField(rightFields)
              });
          }
        }
      }
    }

    // 平台职责：把中间表的语义角色显式标注进元数据，前端按标志通用渲染，
    // 不再自行推断「哪个子表是中间表 / 是否可编辑 / 抽屉该显示哪些列」：
    // - isJunction/junctionFor：标识中间表及其所属关系；
    // - editable=false：写入统一走关系 (引擎保存时全删全插)，表单不渲染编辑网格；
    // - detailFields=全部字段：明细抽屉完整罗列真实关联行 (含外键)。
    // 查询始终返回表的真实数据结构 (配置列 + 权限脱敏)，不附加合成字段。
    for (const rel of relations) {
      const junctionSub = subTables.find(s => s.tableName === rel.junctionTable);
      if (junctionSub) {
        junctionSub.isJunction = true;
        junctionSub.junctionFor = rel.name;
        junctionSub.editable = false;
        junctionSub.detailFields = junctionSub.fields.map(f => f.columnName);
      }
    }

    return {
      id: dbModule.id,
      name: dbModule.name,
      description: dbModule.description,
      mainTable,
      subTables,
      joinTables,
      relations
    };
  }


  /**
   * (方案A核心) 从全局 ER 定义推断两张表之间的关联路径
   * 必须同时提供字段关联元数据 (relation_meta + relation_field_meta) 才能准确判断关系类型
   */
  async resolveRelation(sourceTableName: string, targetTableName: string): Promise<any> {
    // 1. 获取两张表的表元数据
    const sourceMeta = await this.knex('table_meta').where('table_name', sourceTableName).first();
    const targetMeta = await this.knex('table_meta').where('table_name', targetTableName).first();
    if (!sourceMeta || !targetMeta) return null;

    // 2. 获取源表在 relation_field_meta 中的所有参与记录
    const sourceRels = await this.knex('relation_field_meta')
      .join('field_meta', 'relation_field_meta.field_meta_id', 'field_meta.id')
      .where('field_meta.table_meta_id', sourceMeta.id)
      .select('relation_field_meta.relation_id', 'field_meta.column_name', 'relation_field_meta.cardinality');

    // 3. 获取目标表在 relation_field_meta 中的所有参与记录
    const targetRels = await this.knex('relation_field_meta')
      .join('field_meta', 'relation_field_meta.field_meta_id', 'field_meta.id')
      .where('field_meta.table_meta_id', targetMeta.id)
      .select('relation_field_meta.relation_id', 'field_meta.column_name', 'relation_field_meta.cardinality');

    // 4. 找到它们的交集（共同参与的 relation_id）
    for (const sRel of sourceRels) {
      const match = targetRels.find(tRel => tRel.relation_id === sRel.relation_id);
      if (match) {
        // 构建 RelationType
        let relType: RelationType = '1:1';
        if (sRel.cardinality === '1' && match.cardinality === 'N') relType = '1:N';
        else if (sRel.cardinality === 'N' && match.cardinality === '1') relType = 'N:1';
        
        return {
          relationType: relType,
          left: sRel.column_name,
          right: match.column_name
        };
      }
    }
    return null;
  }

  async addModule(moduleData: any): Promise<void> {
    const tableMeta = moduleData.entity ? await this.knex('table_meta').where('table_name', moduleData.entity).first() : null;
    if (moduleData.entity && !tableMeta) throw new BadRequestException('未找到物理表');
    if (tableMeta) await this.prepareBusinessTables([Number(tableMeta.id)]);
    await this.knex('module_meta').insert({
      id: moduleData.id,
      name: moduleData.name,
      description: moduleData.desc
    });
    
    // 如果传了 entity，自动作为主表
    if (moduleData.entity) {
      if (tableMeta) {
        await this.knex('module_table_meta').insert({
          module_id: moduleData.id,
          table_meta_id: tableMeta.id,
          sort_order: 1
        });
      }
    }
  }

  async updateModule(id: string, moduleData: any): Promise<void> {
    await this.knex('module_meta')
      .where('id', id)
      .update({
        name: moduleData.name,
        description: moduleData.desc,
        updated_at: this.knex.fn.now()
      });
  }

  async deleteModule(id: string): Promise<void> {
    await this.knex('module_table_meta').where('module_id', id).delete();
    await this.knex('module_meta').where('id', id).delete();
  }

  async addModuleEntity(moduleId: string, entityData: any): Promise<string> {
    // entityData.name 即为物理表名
    const tableMeta = await this.knex('table_meta').where('table_name', entityData.name).first();
    if (!tableMeta) throw new Error('未找到物理表');
    await this.prepareBusinessTables([Number(tableMeta.id)]);

    // 查找最大 sort_order
    const current = await this.knex('module_table_meta')
      .where('module_id', moduleId)
      .max('sort_order as maxSort')
      .first();
    const nextSort = (current?.maxSort || 0) + 1;

    await this.knex('module_table_meta').insert({
      module_id: moduleId,
      table_meta_id: tableMeta.id,
      sort_order: nextSort
    });
    return tableMeta.id.toString();
  }

  async syncModuleEntities(moduleId: string, entityNames: string[]): Promise<void> {
    if (entityNames?.length) {
      const tables = await this.knex('table_meta').whereIn('table_name', entityNames);
      if (entityNames.some(name => !tables.some(t => t.table_name === name))) throw new BadRequestException('未找到物理表');
      await this.prepareBusinessTables(tables.map(t => Number(t.id)));
    }
    const trx = await this.knex.transaction();
    try {
      // 1. 删除所有关联表（保留主表，即 sort_order = 1 的记录）
      await trx('module_table_meta')
        .where('module_id', moduleId)
        .where('sort_order', '>', 1)
        .delete();

      // 2. 批量重新插入关联表
      if (entityNames && entityNames.length > 0) {
        const tables = await trx('table_meta').whereIn('table_name', entityNames);
        const inserts = entityNames.map((name, index) => {
          const table = tables.find(t => t.table_name === name);
          if (!table) throw new Error(`未找到表: ${name}`);
          return {
            module_id: moduleId,
            table_meta_id: table.id,
            sort_order: index + 2
          };
        });
        if (inserts.length > 0) {
          await trx('module_table_meta').insert(inserts);
        }
      }
      await trx.commit();
    } catch (e) {
      await trx.rollback();
      throw e;
    }
  }

  async deleteModuleEntity(moduleId: string, entityId: string): Promise<number> {
    // entityId 在这里即为 table_meta_id；返回删除行数供调用方判定 404
    return await this.knex('module_table_meta')
      .where('module_id', moduleId)
      .where('table_meta_id', entityId)
      .delete();
  }

}

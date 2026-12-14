import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { Knex } from 'knex';
import { ModulesService } from '../modules/modules.service';
import { PermissionsService } from '../permissions/permissions.service';
import { DataChangeLogService } from '../audit/data-change-log.service';
import { QueryPayload } from './engine.dto';

@Injectable()
export class EngineService {
  constructor(
    @Inject('BUSINESS_DB') private readonly knex: Knex,
    @Inject('CONFIG_DB') private readonly configDb: Knex,
    private readonly permissionsService: PermissionsService,
    private readonly modulesService: ModulesService,
    private readonly changeLogService: DataChangeLogService,
  ) {}

  /** 待恢复流程禁止修改对应单据，避免重试覆盖新的业务变更。 */
  async assertNoPendingSync(moduleId: string, logicalId: any, ownJob?: string) {
    if (logicalId == null) return;
    let q = this.configDb('workflow_sync_job as j').join('sys_approval_instance as i', 'j.business_no', 'i.business_no')
      .where({ 'i.module_id': moduleId, 'i.target_record_id': String(logicalId), 'j.state': 'pending' });
    if (ownJob) q = q.whereNot('j.id', ownJob);
    const pending = await q.select('j.business_no').first();
    if (pending) throw new BadRequestException(`单据流程 ${pending.business_no} 存在待恢复的业务同步，请先恢复`);
  }

  async assertNoActiveWorkflow(moduleId: string, logicalId: any) {
    const active = await this.configDb('sys_approval_instance').where({ module_id: moduleId, target_record_id: String(logicalId), macro_status: 1 }).first();
    if (active) throw new BadRequestException('单据存在进行中的审批，请通过审批流程处理');
  }

  /** 只接受明确登记的人员，不把角色的代表人员推测为创建人。 */
  async explicitCreatorId(code?: string | null): Promise<number | null> {
    if (!code) return null;
    const user = await this.configDb('sys_user').where({ code }).first();
    return user?.id ?? null;
  }

  /** 区分缺少归属（允许首次提交认领）与单据/注册身份异常（不可认领）。 */
  async getDocumentCreatorInfo(moduleId: string, logicalId: any): Promise<{ creator: string | null; claimable: boolean }> {
    if (logicalId == null) return { creator: null, claimable: false };
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta?.mainTable || !this.isVersioned(meta)) return { creator: null, claimable: false };
    if (!await this.knex(meta.mainTable.tableName).where({ logical_id: logicalId }).where('status', '<>', -99).first()) return { creator: null, claimable: false };
    const row = await this.knex('document_creator').where({ root_table: meta.mainTable.tableName, logical_id: logicalId }).first();
    if (row?.creator_user_id == null) return { creator: null, claimable: true };
    const user = await this.configDb('sys_user').where({ id: row.creator_user_id }).first();
    return { creator: user?.code ?? null, claimable: false };
  }
  async getDocumentCreator(moduleId: string, logicalId: any): Promise<string | null> {
    return (await this.getDocumentCreatorInfo(moduleId, logicalId)).creator;
  }

  /** 主表是否版本化 (含 logical_id + version 列) */
  isVersioned(meta: any): boolean {
    if (typeof meta?.mainTable?.isVersioned === 'boolean') return meta.mainTable.isVersioned;
    const cols = (meta?.mainTable?.fields || []).map((f: any) => f.columnName);
    return cols.includes('logical_id') && cols.includes('version');
  }

  /** 版本化主表：按逻辑 id 解析物理版本行 (指定 version 或当前生效版本 status<>-99 的最新 version) */
  private async resolveVersionRow(meta: any, logicalId: any, version?: number | null, db: Knex | Knex.Transaction = this.knex): Promise<any> {
    const t = meta.mainTable.tableName;
    let q = db(t).where('logical_id', logicalId);
    if (version !== undefined && version !== null) {
      q = q.where('version', version);
    } else {
      q = q.where('status', '<>', -99).orderBy('version', 'desc');
    }
    return q.first();
  }

  /** 列表查询注入「当前生效版本」谓词 (status<>-99 且 version 为该单据最大) */
  private applyCurrentVersionFilter(query: any, tableName: string) {
    query.where(`${tableName}.status`, '<>', -99)
      .whereRaw(
        `${tableName}.version = (SELECT MAX(o2.version) FROM ${tableName} o2 WHERE o2.logical_id = ${tableName}.logical_id AND o2.status <> -99)`
      );
  }

  /**
   * 动态多条件通用数据查询（包含列表、详情、位掩码列级权限拦截及子表加载）
   */
  async executeQueryPayload(moduleId: string, payload: QueryPayload, roleCode: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta) {
      throw new NotFoundException(`模块不存在: ${moduleId}`);
    }
    if (!meta.mainTable) {
      throw new BadRequestException(`模块主表未配置`);
    }

    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);

    const readableMainFields = meta.mainTable.fields.filter(f =>
      this.permissionsService.hasReadPermission(roleCode, meta.mainTable.tableName, f.columnName, permMap)
    );
    if (readableMainFields.length === 0) {
      throw new BadRequestException(`表 [${meta.mainTable.tableName}] 无任何可读字段`);
    }

    const versioned = this.isVersioned(meta);

    if (payload.id !== undefined && payload.id !== null) {
      // ================== 详情模式 ==================
      // 版本化：payload.id 为逻辑 id，解析到物理版本行 (指定 version 或当前生效版本)
      let mainRow: any;
      let physicalId: any = payload.id;
      if (versioned) {
        mainRow = await this.resolveVersionRow(meta, payload.id, payload.version);
        if (!mainRow) return null;
        physicalId = mainRow.id;
      } else {
        mainRow = await this.knex(meta.mainTable.tableName).where('id', payload.id).first();
        if (!mainRow) return null;
      }

      const detailResult: Record<string, any> = {};
      
      // 组装主表字段并实现列遮罩脱敏
      const mainWithOpt = payload.with?.find(w => w.tableName === meta.mainTable.tableName);
      const mainObj: Record<string, any> = {};
      for (const field of meta.mainTable.fields) {
        if (mainWithOpt && mainWithOpt.fields && !mainWithOpt.fields.includes(field.columnName)) {
          continue;
        }
        const hasRead = this.permissionsService.hasReadPermission(roleCode, meta.mainTable.tableName, field.columnName, permMap);
        if (hasRead) {
          mainObj[field.columnName] = mainRow[field.columnName];
        } else {
          mainObj[field.columnName] = '***';
        }
      }
      // 版本化：对外 id 统一为逻辑 id (物理 id 仅内部用于子表外键)
      if (versioned) mainObj.id = mainRow.logical_id;
      detailResult[meta.mainTable.tableName] = mainObj;

      // 组装 1:1/N:1 JOIN 表
      const activeJoinTables = meta.joinTables.filter(jt =>
        payload.with && payload.with.some(w => w.tableName === jt.tableName)
      );

      for (const joinTable of activeJoinTables) {
        const withOpt = payload.with?.find(w => w.tableName === joinTable.tableName);
        const joinMatch = joinTable.joinOn.match(/([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)/);
        if (joinMatch) {
          const [, leftTable, leftCol, rightTable, rightCol] = joinMatch;
          const leftVal = leftTable === meta.mainTable.tableName ? mainRow[leftCol] : mainRow[rightCol];
          if (leftVal !== undefined && leftVal !== null) {
            const joinRow = await this.knex(joinTable.tableName)
              .where(leftTable === meta.mainTable.tableName ? rightCol : leftCol, leftVal)
              .first();
            
            if (joinRow) {
              const nestedObj: Record<string, any> = {};
              for (const field of joinTable.fields) {
                if (withOpt && withOpt.fields && !withOpt.fields.includes(field.columnName)) {
                  continue;
                }
                if (this.permissionsService.hasReadPermission(roleCode, joinTable.tableName, field.columnName, permMap)) {
                  nestedObj[field.columnName] = joinRow[field.columnName];
                } else {
                  nestedObj[field.columnName] = '***';
                }
              }
              detailResult[joinTable.tableName] = nestedObj;
            } else {
              detailResult[joinTable.tableName] = null;
            }
          }
        }
      }

      // 级联拉取
      if (payload.with && payload.with.length > 0) {
        for (const withOpt of payload.with) {
          const subTable = meta.subTables.find(s => s.tableName === withOpt.tableName);
          if (subTable) {
            const children = await this.knex(subTable.tableName).where(subTable.foreignKey, physicalId);
            const filteredChildren = children.map(child => {
              const cleaned: Record<string, any> = {};
              for (const field of subTable.fields) {
                if (withOpt.fields && !withOpt.fields.includes(field.columnName)) {
                  continue;
                }
                if (this.permissionsService.hasReadPermission(roleCode, subTable.tableName, field.columnName, permMap)) {
                  cleaned[field.columnName] = child[field.columnName];
                } else {
                  cleaned[field.columnName] = '***';
                }
              }
              return cleaned;
            });
            detailResult[subTable.tableName] = filteredChildren;
          }

          const rel = meta.relations.find(r => r.name === withOpt.tableName || r.rightTable === withOpt.tableName);
          if (rel) {
            const rightFields = await this.configDb('field_meta')
              .join('table_meta', 'field_meta.table_meta_id', 'table_meta.id')
              .where('table_meta.table_name', rel.rightTable)
              .select('field_meta.column_name');

            const rightRows = await this.knex(rel.rightTable)
              .join(rel.junctionTable, `${rel.rightTable}.${rel.rightJoinColumn}`, '=', `${rel.junctionTable}.${rel.rightFk}`)
              .where(`${rel.junctionTable}.${rel.leftFk}`, physicalId)
              .select(`${rel.rightTable}.*`);

            const filteredRelations = rightRows.map(row => {
              const cleaned: Record<string, any> = {};
              rightFields.forEach(f => {
                if (withOpt.fields && !withOpt.fields.includes(f.column_name)) {
                  return;
                }
                if (this.permissionsService.hasReadPermission(roleCode, rel.rightTable, f.column_name, permMap)) {
                  cleaned[f.column_name] = row[f.column_name];
                } else {
                  cleaned[f.column_name] = '***';
                }
              });
              return cleaned;
            });
            detailResult[rel.rightTable] = filteredRelations;
          }
        }
      }

      return detailResult;
    } else {
      // ================== 列表模式 ==================
      const query = this.knex(meta.mainTable.tableName);

      // 版本化：仅返回当前生效版本 (草稿/历史/取消不出现)
      if (versioned) {
        this.applyCurrentVersionFilter(query, meta.mainTable.tableName);
      }

      const activeJoins = meta.joinTables.filter(jt =>
        payload.with && payload.with.some(w => w.tableName === jt.tableName)
      );

      for (const joinTable of activeJoins) {
        const joinMatch = joinTable.joinOn.match(/([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)/);
        if (joinMatch) {
          const [, leftTable, leftCol, rightTable, rightCol] = joinMatch;
          query.leftJoin(
            joinTable.tableName,
            `${leftTable}.${leftCol}`,
            '=',
            `${rightTable}.${rightCol}`
          );
        }
      }

      const selectFields: any[] = [];
      
      const mainWithOpt = payload.with?.find(w => w.tableName === meta.mainTable.tableName);
      meta.mainTable.fields.forEach(f => {
        if (mainWithOpt && mainWithOpt.fields && !mainWithOpt.fields.includes(f.columnName)) {
          return;
        }
        if (this.permissionsService.hasReadPermission(roleCode, meta.mainTable.tableName, f.columnName, permMap)) {
          selectFields.push(`${meta.mainTable.tableName}.${f.columnName} AS ${meta.mainTable.tableName}_${f.columnName}`);
        }
      });

      for (const joinTable of activeJoins) {
        const withOpt = payload.with?.find(w => w.tableName === joinTable.tableName);
        joinTable.fields.forEach(f => {
          if (withOpt && withOpt.fields && !withOpt.fields.includes(f.columnName)) {
            return;
          }
          if (this.permissionsService.hasReadPermission(roleCode, joinTable.tableName, f.columnName, permMap)) {
            selectFields.push(`${joinTable.tableName}.${f.columnName} AS ${joinTable.tableName}_${f.columnName}`);
          }
        });
      }

      query.select(selectFields);

      // 应用过滤器
      if (payload.filters && payload.filters.length > 0) {
        payload.filters.forEach(filter => {
          const table = filter.tableName || meta.mainTable.tableName;
          if (this.permissionsService.hasReadPermission(roleCode, table, filter.field, permMap)) {
            if (filter.op.toLowerCase() === 'like') {
              query.where(`${table}.${filter.field}`, 'like', `%${filter.value}%`);
            } else {
              query.where(`${table}.${filter.field}`, filter.op, filter.value);
            }
          }
        });
      }

      // 应用排序
      if (payload.sorts && payload.sorts.length > 0) {
        payload.sorts.forEach(sort => {
          let sortField = sort.field;
          let sortTable = meta.mainTable.tableName;
          
          const match = sort.field.match(/^([a-zA-Z0-9_]+)_([a-zA-Z0-9_]+)$/);
          if (match) {
            sortTable = match[1];
            sortField = match[2];
          }

          if (this.permissionsService.hasReadPermission(roleCode, sortTable, sortField, permMap)) {
            query.orderBy(`${sortTable}.${sortField}`, sort.dir);
          }
        });
      } else {
        query.orderBy(`${meta.mainTable.tableName}.id`, 'DESC');
      }

      // 总数计算
      const totalQuery = query.clone().clearSelect().clearOrder().count('* as total');
      const countRes = await totalQuery;
      const total = countRes[0]?.total ? parseInt(countRes[0].total.toString()) : 0;

      const page = payload.page || 1;
      const size = payload.size || 10;
      query.limit(size).offset((page - 1) * size);

      const rows = await query;

      // 列表内级联拉取子表
      if (payload.with && payload.with.length > 0 && rows.length > 0) {
        const parentIds = rows.map(r => r[`${meta.mainTable.tableName}_id`]).filter(Boolean);
        
        for (const withOpt of payload.with) {
          const subTable = meta.subTables.find(s => s.tableName === withOpt.tableName);
          if (subTable && parentIds.length > 0) {
            const allChildren = await this.knex(subTable.tableName).whereIn(subTable.foreignKey, parentIds);

            rows.forEach(row => {
              const parentId = row[`${meta.mainTable.tableName}_id`];
              const matched = allChildren.filter(c => c[subTable.foreignKey] === parentId);
              
              row[subTable.tableName] = matched.map(child => {
                const cleaned: Record<string, any> = {};
                for (const field of subTable.fields) {
                  if (withOpt.fields && !withOpt.fields.includes(field.columnName)) {
                    continue;
                  }
                  if (this.permissionsService.hasReadPermission(roleCode, subTable.tableName, field.columnName, permMap)) {
                    cleaned[field.columnName] = child[field.columnName];
                  } else {
                    cleaned[field.columnName] = '***';
                  }
                }
                return cleaned;
              });
            });
          }

          const rel = meta.relations.find(r => r.name === withOpt.tableName || r.rightTable === withOpt.tableName);
          if (rel && parentIds.length > 0) {
            const junctionRows = await this.knex(rel.junctionTable)
              .join(rel.rightTable, `${rel.junctionTable}.${rel.rightFk}`, '=', `${rel.rightTable}.${rel.rightJoinColumn}`)
              .whereIn(`${rel.junctionTable}.${rel.leftFk}`, parentIds)
              .select(`${rel.junctionTable}.${rel.leftFk} as parent_id`, `${rel.rightTable}.*`);

            const rightFields = await this.configDb('field_meta')
              .join('table_meta', 'field_meta.table_meta_id', 'table_meta.id')
              .where('table_meta.table_name', rel.rightTable)
              .select('field_meta.column_name');

            rows.forEach(row => {
              const parentId = row[`${meta.mainTable.tableName}_id`];
              const matched = junctionRows.filter(j => j.parent_id === parentId);

              row[rel.rightTable] = matched.map(rightRow => {
                const cleaned: Record<string, any> = {};
                rightFields.forEach(f => {
                  if (withOpt.fields && !withOpt.fields.includes(f.column_name)) {
                    return;
                  }
                  if (this.permissionsService.hasReadPermission(roleCode, rel.rightTable, f.column_name, permMap)) {
                    cleaned[f.column_name] = rightRow[f.column_name];
                  } else {
                    cleaned[f.column_name] = '***';
                  }
                });
                return cleaned;
              });
            });
          }
        }
      }
      // 列表内后置处理：将主表及 1:1/N:1 JOIN 表扁平字段打包嵌套为对象结构
      if (rows.length > 0) {
        rows.forEach(row => {
          // 1. 打包主表
          const mainObj: Record<string, any> = {};
          const mainWithOpt = payload.with?.find(w => w.tableName === meta.mainTable.tableName);
          meta.mainTable.fields.forEach(f => {
            if (mainWithOpt && mainWithOpt.fields && !mainWithOpt.fields.includes(f.columnName)) {
              return;
            }
            const keyName = `${meta.mainTable.tableName}_${f.columnName}`;
            if (row[keyName] !== undefined) {
              mainObj[f.columnName] = row[keyName];
              delete row[keyName];
            } else {
              mainObj[f.columnName] = '***';
            }
          });
          // 版本化：对外 id 统一为逻辑 id (子表级联已在前面按物理 id 完成)
          if (versioned && mainObj.logical_id !== undefined && mainObj.logical_id !== '***') {
            mainObj.id = mainObj.logical_id;
          }
          row[meta.mainTable.tableName] = mainObj;

          // 2. 打包 JOIN 关联表
          for (const joinTable of activeJoins) {
            const withOpt = payload.with?.find(w => w.tableName === joinTable.tableName);
            const nestedObj: Record<string, any> = {};
            let hasData = false;
            joinTable.fields.forEach(f => {
              if (withOpt && withOpt.fields && !withOpt.fields.includes(f.columnName)) {
                return;
              }
              const keyName = `${joinTable.tableName}_${f.columnName}`;
              if (row[keyName] !== undefined) {
                nestedObj[f.columnName] = row[keyName];
                delete row[keyName];
                hasData = true;
              } else {
                nestedObj[f.columnName] = '***';
                hasData = true;
              }
            });
            row[joinTable.tableName] = hasData ? nestedObj : null;
          }
        });
      }


      return {
        rows,
        total,
        page,
        size
      };
    }
  }

  /**
   * N:M 关联写入鉴权 (P1 收口)。
   * 有权修改关联 = 管理员，或中间表外键列具备写权限 (显式配置)，
   * 或主表具备写能力 (模块级：能编辑主记录即可维护其关联)。
   * 中间表是引擎维护的关系管道，业务角色通常经主表编辑权间接获得关联维护权；
   * 只读角色 (如 viewer/流程角色) 既无中间表写权限也无主表写能力 → 拒绝。
   */
  private canModifyRelation(rel: any, meta: any, roleCode: string, permMap: Map<string, number>, isUpdate: boolean): boolean {
    if (roleCode === 'admin') return true;
    const j = rel.junctionTable;
    // 路径1：中间表外键列写权限 (全删全插需同时具备 CREATE 与 UPDATE)
    const junctionWrite =
      this.permissionsService.hasWritePermission(roleCode, j, rel.leftFk, permMap, false) &&
      this.permissionsService.hasWritePermission(roleCode, j, rel.rightFk, permMap, false) &&
      this.permissionsService.hasWritePermission(roleCode, j, rel.leftFk, permMap, true) &&
      this.permissionsService.hasWritePermission(roleCode, j, rel.rightFk, permMap, true);
    if (junctionWrite) return true;
    // 路径2：主表写能力 (模块级回退)
    return meta.mainTable.fields.some((f: any) =>
      f.columnName !== 'id' && f.columnName !== 'created_at' && f.columnName !== 'updated_at' &&
      this.permissionsService.hasWritePermission(roleCode, meta.mainTable.tableName, f.columnName, permMap, isUpdate)
    );
  }

  /**
   * 事务性一键级联保存记录（包含列级权限校验、一对多物理覆盖及多对多同步）
   */
  async saveModuleRecord(moduleId: string, data: any, roleCode: string, auditOperator?: string, externalTrx?: Knex.Transaction) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta) {
      throw new NotFoundException(`模块不存在: ${moduleId}`);
    }
    if (!meta.mainTable) {
      throw new BadRequestException(`模块主表未配置`);
    }

    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);
    
    // 支持主表数据嵌套在以表名命名的属性下 (如 data.orders.order_no)
    const mainData = data[meta.mainTable.tableName] || data;
    const isUpdate = mainData.id !== undefined && mainData.id !== null;
    const versioned = this.isVersioned(meta);
    if (versioned && isUpdate) {
      await this.assertNoPendingSync(moduleId, mainData.id);
      if (!externalTrx) {
        await this.assertNoActiveWorkflow(moduleId, mainData.id);
      }
    }
    // 版本化主表：logical_id/version/status 为系统/生命周期列，不允许直接保存
    const versionSystemCols = ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at'];

    // 版本化更新：解析当前生效物理行并校验生命周期 (仅 status=0 草稿可直接编辑)
    let physicalId: any = mainData.id;
    let logicalId: any = mainData.id;
    if (versioned && isUpdate) {
      const cur = await this.resolveVersionRow(meta, mainData.id, null, externalTrx ?? this.knex);
      if (!cur) {
        throw new NotFoundException(`单据不存在: ${mainData.id}`);
      }
      if (Number(cur.status) !== 0) {
        throw new BadRequestException('单据已冻结或审批在途，禁止直接编辑，请发起变更审批生成新版本');
      }
      physicalId = cur.id;
      logicalId = cur.logical_id;
    }

    // 身份查询使用配置库，必须在业务事务之前完成，避免同连接重入。
    const auditIdentity = versioned ? await this.changeLogService.resolveIdentity(auditOperator ?? roleCode) : null;
    const creatorId = versioned && !isUpdate ? await this.explicitCreatorId(auditOperator ?? roleCode) : null;
    const trx = externalTrx ?? await this.knex.transaction();
    try {
      let auditBefore: any = null;
      if (versioned) {
        if (isUpdate) {
          const current = await trx(meta.mainTable.tableName).where('logical_id', logicalId)
            .where('status', '<>', -99).orderBy('version', 'desc').first();
          if (!current || String(current.id) !== String(physicalId) || Number(current.status) !== 0) {
            throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
          }
          auditBefore = await this.changeLogService.snapshot(meta, physicalId, trx);
        } else auditBefore = { main: {}, subs: {}, junctions: {} };
      }
      const mainFieldsToSave: Record<string, any> = {};
      
      for (const field of meta.mainTable.fields) {
        if (field.columnName === 'id' || field.columnName === 'logical_id') continue;
        if (versioned && versionSystemCols.includes(field.columnName)) continue;
        if (mainData[field.columnName] !== undefined) {
          const hasWrite = this.permissionsService.hasWritePermission(roleCode, meta.mainTable.tableName, field.columnName, permMap, isUpdate);
          if (!hasWrite) {
            throw new BadRequestException(
              `表 [${meta.mainTable.tableName}] 字段 [${field.columnName}] 不允许${isUpdate ? '修改' : '写入'}`
            );
          }
          mainFieldsToSave[field.columnName] = mainData[field.columnName];
        }
      }

      await this.validateReferenceValues(meta, mainFieldsToSave, trx);

      // 版本化：order_no 在「当前生效版本」中唯一 (引擎写入路径校验，单连接串行无竞态)
      if (versioned && mainFieldsToSave.order_no !== undefined) {
        const t = meta.mainTable.tableName;
        let conflictQ = trx(t).where('order_no', mainFieldsToSave.order_no)
          .where('status', '<>', -99)
          .whereRaw(`version = (SELECT MAX(o2.version) FROM ${t} o2 WHERE o2.logical_id = ${t}.logical_id AND o2.status <> -99)`);
        if (isUpdate) conflictQ = conflictQ.where('logical_id', '<>', logicalId);
        const conflict = await conflictQ.first();
        if (conflict) {
          throw new BadRequestException(`订单号已存在: ${mainFieldsToSave.order_no}`);
        }
      }

      let mainRecordId = physicalId;

      if (isUpdate) {
        await trx(meta.mainTable.tableName)
          .where('id', physicalId)
          .update({
            ...mainFieldsToSave,
            updated_at: trx.fn.now()
          });
        mainRecordId = physicalId;
      } else {
        const insertData: Record<string, any> = {
          ...mainFieldsToSave,
          created_at: trx.fn.now(),
          updated_at: trx.fn.now()
        };
        if (versioned) {
          insertData.logical_id = 0; // 占位，插入后回填物理 id (首版 logical_id = id)
          insertData.version = 1;
          insertData.status = 0;
        }
        const [insertedId] = await trx(meta.mainTable.tableName).insert(insertData);
        mainRecordId = insertedId;
        if (versioned) {
          // 物理/逻辑 ID 复用会把已删除单据的审计归到新单据，宁可拒绝。
          const reused = await trx('document_deleted_version').where('root_table', meta.mainTable.tableName)
            .andWhere(q => q.where('root_id', insertedId).orWhere('logical_id', insertedId)).first();
          if (reused) throw new BadRequestException('新行 ID 与已删除版本冲突，拒绝复用审计身份');
          await trx(meta.mainTable.tableName).where('id', insertedId).update({ logical_id: insertedId });
          logicalId = insertedId;
          await trx('document_creator').insert({ root_table: meta.mainTable.tableName, logical_id: insertedId, creator_user_id: creatorId, creator_source: creatorId == null ? 'unknown' : 'actual' });
        }
      }


      // 级联处理一对多子表 (SUB)
      for (const subTable of meta.subTables) {
        if (data[subTable.tableName] !== undefined) {
          const incomingItems = data[subTable.tableName] || [];
          
          for (const item of incomingItems) {
            const itemIsUpdate = item.id !== undefined && item.id !== null;
            for (const field of subTable.fields) {
              if (field.columnName === 'id' || field.columnName === 'logical_id' || field.columnName === subTable.foreignKey) continue;
              if (item[field.columnName] !== undefined) {
                const hasWrite = this.permissionsService.hasWritePermission(roleCode, subTable.tableName, field.columnName, permMap, itemIsUpdate);
                if (!hasWrite) {
                  throw new BadRequestException(
                    `表 [${subTable.tableName}] 字段 [${field.columnName}] 不允许${itemIsUpdate ? '修改' : '写入'}`
                  );
                }
              }
            }
          }

          const existingItems = await trx(subTable.tableName).where(subTable.foreignKey, mainRecordId).select('id');
          const existingIds = existingItems.map(i => i.id);

          const incomingIds = incomingItems.map(i => i.id).filter((id: any) => id !== undefined && id !== null);
          const existingSet = new Set(existingIds.map((id: any) => String(id)));
          const seen = new Set<string>();
          for (const id of incomingIds) {
            const key = String(id);
            if (!existingSet.has(key) || seen.has(key)) {
              throw new BadRequestException(`明细 [${subTable.tableName}] 不属于当前单据或重复: ${id}`);
            }
            seen.add(key);
          }
          const idsToDelete = existingIds.filter(id => !seen.has(String(id)));

          if (idsToDelete.length > 0) {
            await trx(subTable.tableName).whereIn('id', idsToDelete).delete();
          }

          for (const item of incomingItems) {
            const itemFields: Record<string, any> = {};
            subTable.fields.forEach(f => {
              if (f.columnName === 'id' || f.columnName === 'logical_id') return;
              if (f.columnName === subTable.foreignKey) {
                itemFields[f.columnName] = mainRecordId;
              } else if (item[f.columnName] !== undefined) {
                itemFields[f.columnName] = item[f.columnName];
              }
            });

            if (item.id) {
              await trx(subTable.tableName).where('id', item.id).where(subTable.foreignKey, mainRecordId).update(itemFields);
            } else {
              await trx(subTable.tableName).insert(itemFields);
            }
          }
        }
      }

      // 级联处理多对多关系 (RELATION) — 写入鉴权收口 (P1)
      for (const rel of meta.relations) {
        if (data[rel.rightTable] === undefined) continue;

        const incomingRelations = data[rel.rightTable] || [];
        const targetIds: any[] = [...new Set<any>(incomingRelations.map((r: any) => r.id).filter((v: any) => v !== null && v !== undefined))];

        // 鉴权1：关联修改权 (中间表写权限 或 主表写能力)
        if (!this.canModifyRelation(rel, meta, roleCode, permMap, isUpdate)) {
          throw new BadRequestException(`当前角色无权修改模块关联 [${rel.rightTable}]`);
        }

        // 鉴权2：右表可读 (不能关联不可见的记录)
        const rightDisplay = rel.displayField || rel.rightJoinColumn;
        if (targetIds.length > 0 && !this.permissionsService.hasReadPermission(roleCode, rel.rightTable, rightDisplay, permMap)) {
          throw new BadRequestException(`当前角色无权读取关联目标 [${rel.rightTable}]，不能建立关联`);
        }

        // 引用完整性：目标 id 必须真实存在于右表 (业务库无物理外键，引擎兜底)
        if (targetIds.length > 0) {
          const existing = await trx(rel.rightTable).whereIn(rel.rightJoinColumn, targetIds).select(rel.rightJoinColumn);
          const existingIds = new Set(existing.map((e: any) => e[rel.rightJoinColumn]));
          const missing = targetIds.filter((id: any) => !existingIds.has(id));
          if (missing.length > 0) {
            throw new BadRequestException(`关联 [${rel.rightTable}] 存在无效目标 id: ${missing.join(', ')}`);
          }
        }

        // 保留未变化链接的物理行及逻辑身份，仅增删实际变化的链接。
        const links = await trx(rel.junctionTable).where(rel.leftFk, mainRecordId);
        const wanted = new Set(targetIds.map(String));
        const present = new Set(links.map((link: any) => String(link[rel.rightFk])));
        const removed = links.filter((link: any) => !wanted.has(String(link[rel.rightFk]))).map((link: any) => link.id);
        if (removed.length) await trx(rel.junctionTable).where(rel.leftFk, mainRecordId).whereIn('id', removed).delete();
        const added = targetIds.filter((id: any) => !present.has(String(id)));
        if (added.length) await trx(rel.junctionTable).insert(added.map(tId => ({ [rel.leftFk]: mainRecordId, [rel.rightFk]: tId })));
      }

      // 数据和直接保存审计共享业务事务：日志失败则回滚业务变更。
      if (versioned) {
        const auditAfter = await this.changeLogService.snapshot(meta, mainRecordId, trx);
        await this.changeLogService.logDiff(meta, logicalId, auditBefore, auditAfter, mainRecordId, {
          operatorCode: auditOperator ?? roleCode, source: 'save', refId: `SAVE-${Date.now()}`, label: '保存',
        }, trx, auditIdentity);
      }
      if (!externalTrx) await trx.commit();
      // 版本化：对外返回逻辑 id (前端/审批继续用 id 字段，无感)
      return versioned ? logicalId : mainRecordId;
    } catch (e) {
      if (!externalTrx) await trx.rollback();
      throw e;
    }
  }

  /**
   * 查询模块 N:M 关系右表的候选项全集 (供动态表单的多选绑定使用)
   * 按角色列权限过滤/脱敏，与 executeQueryPayload 的 RELATION 装配保持一致。
   */
  async getRelationOptions(moduleId: string, rightTable: string, roleCode: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta) {
      throw new NotFoundException(`模块不存在: ${moduleId}`);
    }

    const rel = meta.relations.find(
      (r: any) => r.rightTable === rightTable || r.name === rightTable,
    );
    if (!rel) {
      throw new NotFoundException(`模块 ${moduleId} 未定义指向 ${rightTable} 的多对多关系`);
    }

    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);

    const rightFields = await this.configDb('field_meta')
      .join('table_meta', 'field_meta.table_meta_id', 'table_meta.id')
      .where('table_meta.table_name', rel.rightTable)
      .orderBy('field_meta.id', 'asc')
      .select('field_meta.column_name');

    const rightRows = await this.knex(rel.rightTable)
      .select(`${rel.rightTable}.*`)
      .orderBy(`${rel.rightTable}.${rel.rightJoinColumn}`, 'asc')
      .limit(200);

    return rightRows.map((row: any) => {
      const cleaned: Record<string, any> = {};
      rightFields.forEach((f: any) => {
        if (this.permissionsService.hasReadPermission(roleCode, rel.rightTable, f.column_name, permMap)) {
          cleaned[f.column_name] = row[f.column_name];
        } else {
          cleaned[f.column_name] = '***';
        }
      });
      return cleaned;
    });
  }

  /**
   * 事务级联物理删除主记录及其从表/关联记录
   */
  /** 校验显式提交的参考键；空值代表解除关联。调用方可传入业务事务。 */
  async validateReferenceValues(meta: any, main: any, db: Knex | Knex.Transaction = this.knex) {
    for (const join of meta.joinTables || []) {
      const value = main?.[join.sourceField];
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string' && typeof value !== 'number') throw new BadRequestException(`关联字段 ${join.sourceField} 无效`);
      const exists = await db(join.tableName).where(join.targetField, value).first(join.targetField);
      if (!exists) throw new BadRequestException(`关联字段 ${join.sourceField} 的所选记录不存在`);
    }
  }

  async validateModuleReferences(moduleId: string, payload: any) {
    const meta = await this.modulesService.getModuleMeta(moduleId);
    if (!meta?.mainTable) throw new NotFoundException(`模块不存在: ${moduleId}`);
    await this.validateReferenceValues(meta, payload?.[meta.mainTable.tableName] || payload || {});
  }

  /** 仅返回模块配置的主表参考关系；每列受 READ 约束。 */
  async getReferenceOptions(moduleId: string, table: string, roleCode: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta?.mainTable) throw new NotFoundException(`模块不存在: ${moduleId}`);
    const join = meta.joinTables.find((j: any) => j.tableName === table);
    if (!join) throw new NotFoundException('模块未配置该参考关系');
    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);
    if (!this.permissionsService.hasReadPermission(roleCode, meta.mainTable.tableName, join.sourceField, permMap) ||
        !this.permissionsService.hasReadPermission(roleCode, table, join.targetField, permMap) ||
        !this.permissionsService.hasReadPermission(roleCode, table, join.displayField, permMap)) return [];
    const rows = await this.knex(table).select(join.fields.map((f: any) => f.columnName)).orderBy(join.targetField);
    return rows.map((row: any) => {
      const result: Record<string, any> = {};
      for (const field of join.fields) result[field.columnName] =
        this.permissionsService.hasReadPermission(roleCode, table, field.columnName, permMap) ? row[field.columnName] : '***';
      return result;
    });
  }

  /**
   * 变更内容对比 (供审批人查看「修改前 → 修改后」)。
   * baseline = 提交审批时的业务快照；payload = 提案值。
   * 按角色 READ 位脱敏，标签取自元数据，并检测审批期间的数据漂移 (drift)。
   */
  async getChangeSet(moduleId: string, recordId: any, baseline: any, payload: any, roleCode: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta || !meta.mainTable) {
      throw new NotFoundException(`模块或主表不存在: ${moduleId}`);
    }
    const tableName = meta.mainTable.tableName;
    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);
    const versioned = this.isVersioned(meta);
    const liveRow = (recordId !== undefined && recordId !== null)
      ? (versioned
          ? await this.resolveVersionRow(meta, recordId)
          : await this.knex(tableName).where('id', recordId).first())
      : null;
    const base = baseline || {};
    const prop = payload || {};

    // 系统维护列 / 生命周期列不参与业务变更对比 (与前端表单 SYSTEM_COLUMNS 口径一致)
    const systemColumns = versioned
      ? ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at']
      : ['id', 'created_at', 'updated_at'];
    const fields = meta.mainTable.fields
      .filter((f: any) => !systemColumns.includes(f.columnName))
      .map((f: any) => {
        const col = f.columnName;
        const readable = this.permissionsService.hasReadPermission(roleCode, tableName, col, permMap);
        const hasProp = Object.prototype.hasOwnProperty.call(prop, col);
        const beforeRaw = base[col];
        const afterRaw = hasProp ? prop[col] : beforeRaw;
        const changed = readable && hasProp && !this.valuesEqual(beforeRaw, afterRaw);
        const drifted = readable && hasProp && !!liveRow && !this.valuesEqual(liveRow[col], prop[col]);
        return {
          columnName: col,
          label: f.label || col,
          dataType: f.dataType,
          before: readable ? this.displayValue(beforeRaw) : '***',
          after: readable ? this.displayValue(afterRaw) : '***',
          changed,
          drifted,
          masked: !readable,
          proposed: hasProp,
        };
      });

    // 解析目标单据可读业务单号 (如订单号 20240102003) 与表显示名，供审批页清晰标识「哪个单据的变更」
    const bizFields = meta.mainTable.fields.filter((f: any) => !systemColumns.includes(f.columnName));
    const noField =
      bizFields.find((f: any) => /(_no|_code|_number|^no$|^code$|^number$)/i.test(f.columnName)) ||
      bizFields.find((f: any) => f.dataType === 'STRING' && f.required) ||
      bizFields.find((f: any) => f.dataType === 'STRING');
    let targetDocNo: string | null = null;
    if (noField && this.permissionsService.hasReadPermission(roleCode, tableName, noField.columnName, permMap)) {
      const rawNo = liveRow?.[noField.columnName] ?? prop?.[noField.columnName] ?? base?.[noField.columnName];
      if (rawNo !== null && rawNo !== undefined && rawNo !== '') targetDocNo = String(rawNo);
    }

    return {
      moduleId,
      moduleName: meta.name || moduleId,
      targetEntity: tableName,
      targetEntityLabel: meta.mainTable.tableNameLabel || tableName,
      targetRecordId: recordId ?? null,
      targetDocNo,
      hasBaseline: !!baseline,
      changedCount: fields.filter((f: any) => f.changed).length,
      driftFields: fields.filter((f: any) => f.drifted).map((f: any) => f.columnName),
      fields,
    };
  }

  /** 宽松相等 (兼容数字/字符串/null 表示差异) */
  private valuesEqual(a: any, b: any): boolean {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) {
      return (a ?? null) === (b ?? null);
    }
    return String(a) === String(b);
  }

  private displayValue(v: any): any {
    return (v === null || v === undefined) ? '' : v;
  }

  async deleteModuleRecord(moduleId: string, id: number | string, auditCtx?: { operatorCode?: string | null; source?: string; refId?: string | null; label?: string | null }, jobId?: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta) {
      throw new NotFoundException(`模块不存在: ${moduleId}`);
    }
    if (!meta.mainTable) {
      throw new BadRequestException(`模块主表未配置`);
    }

    // 删除时保留版本→物理根的最小墓碑；与删除日志和业务删除同事务。
    const versioned = this.isVersioned(meta);
    if (versioned) {
      await this.assertNoPendingSync(moduleId, id, jobId);
      if (!jobId) await this.assertNoActiveWorkflow(moduleId, id);
    }
    const auditIdentity = versioned ? await this.changeLogService.resolveIdentity(auditCtx?.operatorCode ?? null) : null;
    const trx = await this.knex.transaction();
    try {
      if (jobId && await trx('workflow_sync_effect').where('job_id', jobId).first()) { await trx.commit(); return true; }
      const versions = versioned ? await trx(meta.mainTable.tableName).where('logical_id', id).select('id', 'version', 'status') : [];
      if (versioned && !versions.length) throw new NotFoundException(`单据不存在: ${id}`);
      const physicalIds: any[] = versioned ? versions.map((r: any) => r.id) : [id];
      if (versioned) {
        await trx('document_deleted_version').insert(versions.map((v: any) => ({
          root_table: meta.mainTable.tableName, logical_id: id, version: v.version, root_id: v.id, status: v.status,
        })));
        await this.changeLogService.logDelete(meta, id, physicalIds, {
          operatorCode: auditCtx?.operatorCode ?? null, source: auditCtx?.source ?? 'save',
          refId: auditCtx?.refId ?? `DEL-${Date.now()}`, label: auditCtx?.label ?? '删除单据',
        }, trx, auditIdentity);
      }
      for (const subTable of meta.subTables) await trx(subTable.tableName).whereIn(subTable.foreignKey, physicalIds).delete();
      for (const rel of meta.relations) await trx(rel.junctionTable).whereIn(rel.leftFk, physicalIds).delete();
      if (versioned) await trx(meta.mainTable.tableName).where('logical_id', id).delete();
      else await trx(meta.mainTable.tableName).where('id', id).delete();
      if (jobId) await trx('workflow_sync_effect').insert({ job_id: jobId, result: JSON.stringify({ deleted: true }) });
      await trx.commit();
      return true;
    } catch (e) {
      await trx.rollback();
      throw e;
    }
  }
}


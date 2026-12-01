import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { Knex } from 'knex';
import { EngineService } from '../engine/engine.service';
import { ModulesService } from '../modules/modules.service';

/** 系统维护列 / 生命周期列：不参与业务变更对比与 patch，也不随提案直接写入 */
const SYSTEM_COLUMNS = ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at'];

/** 变更记录表 (业务库自包含，合并原 sys_change_patch + sys_document_version) */
const CHANGE_TABLE = 'sys_document_change';

/** 生命周期归档值：99 审批完结 / -99 取消 (与 workflow macro_status 对齐) */
const STATUS_FINALIZED = 99;
const STATUS_CANCELLED = -99;

const safeJsonParse = (str: any, def: any) => {
  try { return str ? JSON.parse(str) : def; } catch { return def; }
};

/**
 * 单据变更与版本服务 (路线 A：业务表冗余版本行，业务库自包含)。
 * - 版本即业务表真实行 (orders.logical_id + version)，全链路复用引擎查询/脱敏/渲染。
 * - sys_document_change (业务库)：每条对应一个版本行的变更明细 (baseline + field-level patch)
 *   与出处 (审批流/操作人/来源)，取代原配置库 sys_change_patch + sys_document_version。
 * - 生命周期由 orders.status 驱动：0 草稿 / (0,99) 审批步骤 / 99 审批完结 / -99 取消。
 *   99 与 -99 即「归档」冻结禁改；冻结后再变更复制出新版本行，老行归档为历史。
 */
@Injectable()
export class DocumentVersionService {
  constructor(
    @Inject('CONFIG_DB') private readonly configDb: Knex,
    @Inject('BUSINESS_DB') private readonly businessDb: Knex,
    private readonly engineService: EngineService,
    private readonly modulesService: ModulesService,
  ) {}

  private async getMeta(moduleId: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta || !meta.mainTable) {
      throw new NotFoundException(`模块或主表不存在: ${moduleId}`);
    }
    return meta;
  }

  /** 宽松相等 (兼容数字/字符串/null) */
  private valuesEqual(a: any, b: any): boolean {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
    return String(a) === String(b);
  }

  /** 计算主表 field-level patch (仅业务字段差异) */
  private computePatch(baselineMain: any, proposedMain: any, fields: any[]): any[] {
    const base = baselineMain || {};
    const prop = proposedMain || {};
    const patch: any[] = [];
    for (const f of fields) {
      const col = f.columnName;
      if (SYSTEM_COLUMNS.includes(col)) continue;
      if (!Object.prototype.hasOwnProperty.call(prop, col)) continue;
      const before = base[col];
      const after = prop[col];
      if (!this.valuesEqual(before, after)) {
        patch.push({ field: col, label: f.label || col, before: before ?? null, after: after ?? null });
      }
    }
    return patch;
  }

  private summarize(patch: any[]): string {
    if (!patch || patch.length === 0) return '无字段变更（确认性审批）';
    return patch.map(p => `${p.label}: ${this.fmt(p.before)} → ${this.fmt(p.after)}`).join('；');
  }

  private fmt(v: any): string {
    return (v === null || v === undefined || v === '') ? '空' : String(v);
  }

  /** 变更对比 (审批人查看修改前→修改后)：以业务库变更记录为准，按角色脱敏 + 漂移检测 */
  async getChangeSet(businessNo: string, roleCode: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException(`流程实例不存在: ${businessNo}`);
    const changeRow = await this.businessDb(CHANGE_TABLE).where({ business_no: businessNo }).first();

    let baseline: any;
    let proposed: any;
    if (changeRow) {
      baseline = safeJsonParse(changeRow.baseline, null);
      const patch = safeJsonParse(changeRow.patch, []);
      proposed = { ...(baseline || {}) };
      patch.forEach((p: any) => { proposed[p.field] = p.after; });
    } else {
      baseline = safeJsonParse(instance.baseline, null);
      proposed = safeJsonParse(instance.payload, {});
    }

    const changeSet = await this.engineService.getChangeSet(
      instance.module_id, instance.target_record_id, baseline, proposed, roleCode || 'viewer',
    );
    return {
      businessNo,
      actionType: instance.action_type,
      reason: instance.reason,
      macroStatus: instance.macro_status,
      patchId: changeRow?.id ?? null,
      patchStatus: changeRow?.status ?? null,
      ...changeSet,
    };
  }

  // ============================================================
  //  版本行操作 (业务库)
  // ============================================================

  /** 当前生效版本行 (status<>-99 的最新 version) */
  private async currentRow(meta: any, logicalId: any): Promise<any> {
    return this.businessDb(meta.mainTable.tableName)
      .where('logical_id', logicalId).where('status', '<>', STATUS_CANCELLED)
      .orderBy('version', 'desc').first();
  }

  /** 工作版本行 (最新 version，含在途/取消，用于生命周期推进) */
  private async workingRow(meta: any, logicalId: any): Promise<any> {
    return this.businessDb(meta.mainTable.tableName)
      .where('logical_id', logicalId).orderBy('version', 'desc').first();
  }

  private async maxVersion(meta: any, logicalId: any): Promise<number> {
    const row = await this.businessDb(meta.mainTable.tableName)
      .where('logical_id', logicalId).max({ m: 'version' }).first();
    return Number(row?.m ?? 0);
  }

  /** 提取主表业务字段 (剔除系统/生命周期列) */
  private mainBusinessFields(meta: any, src: any): Record<string, any> {
    const out: Record<string, any> = {};
    for (const f of meta.mainTable.fields) {
      const col = f.columnName;
      if (SYSTEM_COLUMNS.includes(col)) continue;
      if (src[col] !== undefined) out[col] = src[col];
    }
    return out;
  }

  /** 复制一个版本行 (主表业务字段 + 明细 + 标签) 到新版本物理 id。db 为调用方事务，保证原子。 */
  private async copyVersionRow(meta: any, srcPhysicalId: any, opts: {
    logicalId: any; version: number; status: number; mainOverrides?: Record<string, any>;
  }, db: Knex | Knex.Transaction): Promise<number> {
    const t = meta.mainTable.tableName;
    const src = await db(t).where('id', srcPhysicalId).first();
    if (!src) throw new NotFoundException(`源版本行不存在: ${srcPhysicalId}`);
    const business = this.mainBusinessFields(meta, src);
    const overrides = this.mainBusinessFields(meta, opts.mainOverrides || {});
    // junction 表同时出现在 subTables 与 relations，统一由 relation 循环复制，避免重复插入
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));

    const [newId] = await db(t).insert({
      ...business,
      ...overrides,
      logical_id: opts.logicalId,
      version: opts.version,
      status: opts.status,
      created_at: db.fn.now(),
      updated_at: db.fn.now(),
    });

    // 复制明细 (1:N，跳过 junction)
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      const children = await db(sub.tableName).where(sub.foreignKey, srcPhysicalId);
      for (const child of children) {
        const row: Record<string, any> = { [sub.foreignKey]: newId };
        for (const f of sub.fields) {
          if (f.columnName === 'id' || f.columnName === sub.foreignKey) continue;
          if (child[f.columnName] !== undefined) row[f.columnName] = child[f.columnName];
        }
        await db(sub.tableName).insert(row);
      }
    }
    // 复制标签 (N:M junction)
    for (const rel of meta.relations) {
      const links = await db(rel.junctionTable).where(rel.leftFk, srcPhysicalId);
      for (const link of links) {
        await db(rel.junctionTable).insert({ [rel.leftFk]: newId, [rel.rightFk]: link[rel.rightFk] });
      }
    }
    return newId;
  }

  /** 将提案 payload 的主表业务字段 (+ 可选明细/标签) 应用到指定物理行。db 为调用方事务。 */
  private async applyProposal(meta: any, physicalId: any, payload: any, db: Knex | Knex.Transaction) {
    const t = meta.mainTable.tableName;
    const main = payload?.[t] || payload || {};
    const fields = this.mainBusinessFields(meta, main);
    if (Object.keys(fields).length > 0) {
      await db(t).where('id', physicalId).update({ ...fields, updated_at: db.fn.now() });
    }
    // 明细全量覆盖 (若提案携带；junction 由 relation 循环处理)
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      if (main[sub.tableName] === undefined) continue;
      await db(sub.tableName).where(sub.foreignKey, physicalId).delete();
      for (const item of main[sub.tableName] || []) {
        const row: Record<string, any> = { [sub.foreignKey]: physicalId };
        for (const f of sub.fields) {
          if (f.columnName === 'id' || f.columnName === sub.foreignKey) continue;
          if (item[f.columnName] !== undefined) row[f.columnName] = item[f.columnName];
        }
        await db(sub.tableName).insert(row);
      }
    }
    // 标签全量覆盖 (若提案携带)
    for (const rel of meta.relations) {
      if (main[rel.rightTable] === undefined) continue;
      await db(rel.junctionTable).where(rel.leftFk, physicalId).delete();
      const ids = [...new Set((main[rel.rightTable] || []).map((r: any) => r.id).filter((v: any) => v != null))];
      for (const tid of ids) {
        await db(rel.junctionTable).insert({ [rel.leftFk]: physicalId, [rel.rightFk]: tid });
      }
    }
  }

  /** 写入/更新变更记录 (幂等：同 entity+logical+version 已存在则更新)。db 为调用方事务。 */
  private async upsertChangeRecord(db: Knex | Knex.Transaction, p: {
    moduleId: string; entity: string; logicalId: any; versionNo: number; businessNo: string | null;
    baseline: any; patch: any[]; summary: string; status: string; source: string; operator: string;
  }): Promise<number> {
    const data: Record<string, any> = {
      module_id: p.moduleId,
      target_entity: p.entity,
      logical_id: p.logicalId,
      version_no: p.versionNo,
      business_no: p.businessNo,
      baseline: p.baseline ? JSON.stringify(p.baseline) : null,
      patch: JSON.stringify(p.patch || []),
      change_summary: p.summary,
      status: p.status,
      source: p.source,
      operator: p.operator,
      applied_at: p.status === 'APPLIED' ? db.fn.now() : null,
    };
    const existing = await db(CHANGE_TABLE)
      .where({ target_entity: p.entity, logical_id: p.logicalId, version_no: p.versionNo }).first();
    if (existing) {
      await db(CHANGE_TABLE).where({ id: existing.id }).update(data);
      return existing.id;
    }
    const [id] = await db(CHANGE_TABLE).insert(data);
    return id;
  }

  // ============================================================
  //  工作流生命周期钩子 (配置事务提交后调用)
  // ============================================================

  /**
   * 发起变更：准备工作版本行并置为审批起始步骤，同时写入变更记录 (PENDING)。
   * - UPDATE 草稿(0)：原地应用提案，置 status=initialStatus (不产生冗余版本)。
   * - UPDATE 冻结(99/-99)：复制当前 + 提案生成新版本行 (version=max+1)，老行归档为历史。
   * - INSERT：按提案创建首版 (version=1)，回填实例 target_record_id。
   * 版本行与变更记录在同一业务事务内原子落库。
   */
  async beginChange(businessNo: string, initialStatus: number): Promise<any> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) return null;
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return null;
    const payload = safeJsonParse(instance.payload, {});
    const baseline = safeJsonParse(instance.baseline, null);
    const t = meta.mainTable.tableName;
    const mainPayload = payload?.[t] || payload || {};
    const patch = this.computePatch(baseline, mainPayload, meta.mainTable.fields);
    const summary = this.summarize(patch);
    const operator = instance.submitter_id;

    try {
      if (instance.action_type === 'INSERT') {
        let newId: any;
        await this.businessDb.transaction(async (trx) => {
          const fields = this.mainBusinessFields(meta, mainPayload);
          [newId] = await trx(t).insert({
            ...fields, logical_id: 0, version: 1, status: initialStatus,
            created_at: trx.fn.now(), updated_at: trx.fn.now(),
          });
          await trx(t).where('id', newId).update({ logical_id: newId });
          await this.applyProposal(meta, newId, payload, trx);
          await this.upsertChangeRecord(trx, {
            moduleId: instance.module_id, entity: t, logicalId: newId, versionNo: 1, businessNo,
            baseline, patch, summary, status: 'PENDING', source: 'APPROVAL', operator,
          });
        });
        await this.configDb('sys_approval_instance').where({ business_no: businessNo })
          .update({ target_record_id: String(newId) });
        console.log(`[Version] ${t} 新建单据 #${newId} 进入审批 (status=${initialStatus})`);
        return { logicalId: newId, physicalId: newId, version: 1 };
      }

      const logicalId = instance.target_record_id;
      if (!logicalId) return null;
      const cur = await this.currentRow(meta, logicalId);
      if (!cur) throw new NotFoundException(`单据不存在: ${logicalId}`);

      if (Number(cur.status) === 0) {
        // 草稿：原地应用提案并进入审批 (不产生新版本)
        await this.businessDb.transaction(async (trx) => {
          await this.applyProposal(meta, cur.id, payload, trx);
          await trx(t).where('id', cur.id).update({ status: initialStatus, updated_at: trx.fn.now() });
          await this.upsertChangeRecord(trx, {
            moduleId: instance.module_id, entity: t, logicalId, versionNo: cur.version, businessNo,
            baseline, patch, summary, status: 'PENDING', source: 'APPROVAL', operator,
          });
        });
        console.log(`[Version] ${t}#${logicalId} 草稿 v${cur.version} 进入审批 (status=${initialStatus})`);
        return { logicalId, physicalId: cur.id, version: cur.version };
      }

      // 冻结 (99/-99 归档)：复制当前 + 提案 → 新版本行，老行归档为历史
      const nextVer = (await this.maxVersion(meta, logicalId)) + 1;
      let newId: any;
      await this.businessDb.transaction(async (trx) => {
        newId = await this.copyVersionRow(meta, cur.id, {
          logicalId, version: nextVer, status: initialStatus, mainOverrides: mainPayload,
        }, trx);
        await this.applyProposal(meta, newId, payload, trx);
        await this.upsertChangeRecord(trx, {
          moduleId: instance.module_id, entity: t, logicalId, versionNo: nextVer, businessNo,
          baseline, patch, summary, status: 'PENDING', source: 'APPROVAL', operator,
        });
      });
      console.log(`[Version] ${t}#${logicalId} 归档后变更 → 新版本 v${nextVer} 进入审批 (status=${initialStatus})`);
      return { logicalId, physicalId: newId, version: nextVer };
    } catch (e) {
      console.error(`[Version] 流程 ${businessNo} 发起变更失败: ${(e as Error).message}`);
      throw e;
    }
  }

  /** 审批在途：推进工作版本行 status 到当前审批步骤 */
  async advanceStatus(businessNo: string, stepStatus: number): Promise<void> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || !instance.target_record_id) return;
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return;
    const work = await this.workingRow(meta, instance.target_record_id);
    if (work) {
      await this.businessDb(meta.mainTable.tableName).where('id', work.id)
        .update({ status: stepStatus, updated_at: this.businessDb.fn.now() });
    }
  }

  /** 终审通过：工作版本行 status→99 (归档)，变更记录置 APPLIED */
  async finalizeChange(businessNo: string): Promise<any> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || instance.macro_status !== 99) return null;
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return null;
    const logicalId = instance.target_record_id;
    if (!logicalId) return null;
    const t = meta.mainTable.tableName;

    // DELETE：审批通过后删除全部版本
    if (instance.action_type === 'DELETE') {
      await this.engineService.deleteModuleRecord(instance.module_id, logicalId);
      await this.businessDb(CHANGE_TABLE).where({ business_no: businessNo })
        .update({ status: 'APPLIED', applied_at: this.businessDb.fn.now() });
      console.log(`[Version] ${t}#${logicalId} 删除审批通过，已删除全部版本`);
      return { deleted: true };
    }

    const work = await this.workingRow(meta, logicalId);
    if (!work) return null;
    await this.businessDb(t).where('id', work.id).update({ status: STATUS_FINALIZED, updated_at: this.businessDb.fn.now() });
    await this.businessDb(CHANGE_TABLE).where({ business_no: businessNo })
      .update({ status: 'APPLIED', applied_at: this.businessDb.fn.now() });
    console.log(`[Version] ${t}#${logicalId} 审批完结 → v${work.version} 归档 (status=${STATUS_FINALIZED})`);
    return { versionNo: work.version };
  }

  /** 驳回/撤回：工作版本行 status→-99 (取消归档)，变更记录置 REJECTED */
  async cancelChange(businessNo: string): Promise<void> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || !instance.target_record_id) return;
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return;
    const work = await this.workingRow(meta, instance.target_record_id);
    if (work) {
      await this.businessDb(meta.mainTable.tableName).where('id', work.id)
        .update({ status: STATUS_CANCELLED, updated_at: this.businessDb.fn.now() });
    }
    await this.businessDb(CHANGE_TABLE).where({ business_no: businessNo }).update({ status: 'REJECTED' });
    console.log(`[Version] ${meta.mainTable.tableName}#${instance.target_record_id} 审批驳回 → v${work?.version} 取消归档 (status=${STATUS_CANCELLED})`);
  }

  // ============================================================
  //  版本查询 / 还原
  // ============================================================

  /** 版本列表：业务表全部版本行 + 变更记录元数据 + 当前生效版本标记 */
  async listVersions(moduleId: string, recordId: any) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const rows = await this.businessDb(entity)
      .where('logical_id', recordId).orderBy('version', 'desc')
      .select('id', 'version', 'status', 'created_at', 'updated_at');
    const changes = await this.businessDb(CHANGE_TABLE)
      .where({ target_entity: entity, logical_id: recordId });
    const changeMap = new Map(changes.map((c: any) => [Number(c.version_no), c]));
    const cur = this.engineService.isVersioned(meta) ? await this.currentRow(meta, recordId) : null;
    return rows.map((r: any) => {
      const c: any = changeMap.get(Number(r.version));
      return {
        id: r.id,
        versionNo: r.version,
        status: r.status,
        businessNo: c?.business_no ?? null,
        patchId: c?.id ?? null,
        changeSummary: c?.change_summary ?? (Number(r.version) === 1 ? '初始版本' : ''),
        source: c?.source ?? 'INITIAL',
        operator: c?.operator ?? null,
        createdAt: c?.created_at ?? r.created_at,
        patchStatus: c?.status ?? null,
        isCurrent: cur ? Number(cur.version) === Number(r.version) : false,
      };
    });
  }

  /** 版本详情：按 (logical_id, version) 走引擎查询业务行 (按角色脱敏) + 变更记录 patch */
  async getVersion(moduleId: string, recordId: any, versionNo: number, roleCode: string) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const withTables = [
      ...meta.subTables.map((s: any) => ({ tableName: s.tableName })),
      ...meta.relations.map((r: any) => ({ tableName: r.rightTable })),
    ];
    const document = await this.engineService.executeQueryPayload(
      moduleId, { id: recordId, version: versionNo, with: withTables } as any, roleCode || 'viewer',
    );
    if (!document || !document[entity]) throw new NotFoundException(`版本不存在: v${versionNo}`);
    const change = await this.businessDb(CHANGE_TABLE)
      .where({ target_entity: entity, logical_id: recordId, version_no: versionNo }).first();
    return {
      id: change?.id ?? null,
      versionNo,
      status: document[entity].status,
      businessNo: change?.business_no ?? null,
      changeSummary: change?.change_summary ?? '',
      source: change?.source ?? 'INITIAL',
      operator: change?.operator ?? null,
      createdAt: change?.created_at ?? document[entity].created_at,
      document,
      patch: change ? safeJsonParse(change.patch, []) : [],
    };
  }

  /**
   * 还原历史版本：前向操作——复制目标版本行 → 新版本 (status=99 归档, source=RESTORE)，不破坏版本链。
   * 完整单据 (主表+明细+标签) 一并还原；变更记录直接 APPLIED。
   */
  async restoreVersion(moduleId: string, recordId: any, versionNo: number, operator: string) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    if (!this.engineService.isVersioned(meta)) {
      throw new BadRequestException('该模块未启用版本化');
    }
    const target = await this.businessDb(entity).where({ logical_id: recordId, version: versionNo }).first();
    if (!target) throw new NotFoundException(`版本不存在: v${versionNo}`);

    const cur = await this.currentRow(meta, recordId);
    if (cur && Number(cur.status) > 0 && Number(cur.status) < STATUS_FINALIZED) {
      throw new BadRequestException('单据存在审批在途的变更，请先处理完毕再还原');
    }

    const nextVer = (await this.maxVersion(meta, recordId)) + 1;
    let newId: any;
    await this.businessDb.transaction(async (trx) => {
      newId = await this.copyVersionRow(meta, target.id, {
        logicalId: recordId, version: nextVer, status: STATUS_FINALIZED,
      }, trx);
      await this.upsertChangeRecord(trx, {
        moduleId, entity, logicalId: recordId, versionNo: nextVer, businessNo: null,
        baseline: null, patch: [], summary: `还原自 v${versionNo}`, status: 'APPLIED', source: 'RESTORE',
        operator: operator || 'admin',
      });
    });
    console.log(`[Version] ${entity}#${recordId} 还原 v${versionNo} → 新版本 v${nextVer} (status=${STATUS_FINALIZED})`);
    return { versionNo: nextVer, restoredFrom: versionNo, physicalId: newId };
  }
}

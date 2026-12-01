import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { Knex } from 'knex';
import { EngineService } from '../engine/engine.service';
import { ModulesService } from '../modules/modules.service';

/** 系统维护列 / 生命周期列：不参与业务变更对比与 patch，也不随提案直接写入 */
const SYSTEM_COLUMNS = ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at'];

const safeJsonParse = (str: any, def: any) => {
  try { return str ? JSON.parse(str) : def; } catch { return def; }
};

/**
 * 单据变更与版本服务 (路线 A：业务表冗余版本行)。
 * - 版本即业务表真实行 (orders.logical_id + version)，全链路复用引擎查询/脱敏/渲染。
 * - sys_change_patch：独立变更详情存储 (field-level patch + baseline)，供审批人查看修改前后。
 * - sys_document_version：版本元数据登记 (无 snapshot)，审批完结/还原时登记一条。
 * - 生命周期由 orders.status 驱动：0 草稿 / (0,100) 审批步骤 / 100 完结 / -100 取消。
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

  /** 预备 patch (事务前调用：读元数据/基线，避免事务内读配置库死锁) */
  async preparePatch(moduleId: string, baselineMain: any, payload: any) {
    const meta = await this.getMeta(moduleId);
    const patch = this.computePatch(baselineMain, payload, meta.mainTable.fields);
    return { baseline: baselineMain || null, patch };
  }

  /** 事务内写入变更详情 (独立存储 sys_change_patch)，与实例原子落库 */
  async savePatch(trx: Knex.Transaction, params: {
    businessNo: string; moduleId: string; entity: string; recordId: any;
    baseline: any; patch: any[];
  }) {
    const [id] = await trx('sys_change_patch').insert({
      business_no: params.businessNo,
      module_id: params.moduleId,
      target_entity: params.entity,
      target_record_id: String(params.recordId),
      baseline: params.baseline ? JSON.stringify(params.baseline) : null,
      patch: JSON.stringify(params.patch || []),
      status: 'PENDING',
    });
    return id;
  }

  /** 变更对比 (审批人查看修改前→修改后)：以独立 patch 存储为准，按角色脱敏 + 漂移检测 */
  async getChangeSet(businessNo: string, roleCode: string) {
    const patchRow = await this.configDb('sys_change_patch').where({ business_no: businessNo }).first();
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException(`流程实例不存在: ${businessNo}`);

    let baseline: any;
    let proposed: any;
    if (patchRow) {
      baseline = safeJsonParse(patchRow.baseline, null);
      const patch = safeJsonParse(patchRow.patch, []);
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
      patchId: patchRow?.id ?? null,
      patchStatus: patchRow?.status ?? null,
      ...changeSet,
    };
  }

  // ============================================================
  //  版本行操作 (业务库)
  // ============================================================

  /** 当前生效版本行 (status<>-100 的最新 version) */
  private async currentRow(meta: any, logicalId: any): Promise<any> {
    return this.businessDb(meta.mainTable.tableName)
      .where('logical_id', logicalId).where('status', '<>', -100)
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

  /** 复制一个版本行 (主表业务字段 + 明细 + 标签) 到新版本物理 id (事务内原子复制) */
  private async copyVersionRow(meta: any, srcPhysicalId: any, opts: {
    logicalId: any; version: number; status: number; mainOverrides?: Record<string, any>;
  }): Promise<number> {
    const t = meta.mainTable.tableName;
    const src = await this.businessDb(t).where('id', srcPhysicalId).first();
    if (!src) throw new NotFoundException(`源版本行不存在: ${srcPhysicalId}`);
    const business = this.mainBusinessFields(meta, src);
    const overrides = this.mainBusinessFields(meta, opts.mainOverrides || {});
    // junction 表同时出现在 subTables 与 relations，统一由 relation 循环复制，避免重复插入
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));

    return this.businessDb.transaction(async (trx) => {
      const [newId] = await trx(t).insert({
        ...business,
        ...overrides,
        logical_id: opts.logicalId,
        version: opts.version,
        status: opts.status,
        created_at: trx.fn.now(),
        updated_at: trx.fn.now(),
      });

      // 复制明细 (1:N，跳过 junction)
      for (const sub of meta.subTables) {
        if (junctionTables.has(sub.tableName)) continue;
        const children = await trx(sub.tableName).where(sub.foreignKey, srcPhysicalId);
        for (const child of children) {
          const row: Record<string, any> = { [sub.foreignKey]: newId };
          for (const f of sub.fields) {
            if (f.columnName === 'id' || f.columnName === sub.foreignKey) continue;
            if (child[f.columnName] !== undefined) row[f.columnName] = child[f.columnName];
          }
          await trx(sub.tableName).insert(row);
        }
      }
      // 复制标签 (N:M junction)
      for (const rel of meta.relations) {
        const links = await trx(rel.junctionTable).where(rel.leftFk, srcPhysicalId);
        for (const link of links) {
          await trx(rel.junctionTable).insert({ [rel.leftFk]: newId, [rel.rightFk]: link[rel.rightFk] });
        }
      }
      return newId;
    });
  }

  /** 将提案 payload 的主表业务字段 (+ 可选明细/标签) 应用到指定物理行 */
  private async applyProposal(meta: any, physicalId: any, payload: any) {
    const t = meta.mainTable.tableName;
    const main = payload?.[t] || payload || {};
    const fields = this.mainBusinessFields(meta, main);
    if (Object.keys(fields).length > 0) {
      await this.businessDb(t).where('id', physicalId).update({ ...fields, updated_at: this.businessDb.fn.now() });
    }
    // 明细全量覆盖 (若提案携带；junction 由 relation 循环处理)
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      if (main[sub.tableName] === undefined) continue;
      await this.businessDb(sub.tableName).where(sub.foreignKey, physicalId).delete();
      for (const item of main[sub.tableName] || []) {
        const row: Record<string, any> = { [sub.foreignKey]: physicalId };
        for (const f of sub.fields) {
          if (f.columnName === 'id' || f.columnName === sub.foreignKey) continue;
          if (item[f.columnName] !== undefined) row[f.columnName] = item[f.columnName];
        }
        await this.businessDb(sub.tableName).insert(row);
      }
    }
    // 标签全量覆盖 (若提案携带)
    for (const rel of meta.relations) {
      if (main[rel.rightTable] === undefined) continue;
      await this.businessDb(rel.junctionTable).where(rel.leftFk, physicalId).delete();
      const ids = [...new Set((main[rel.rightTable] || []).map((r: any) => r.id).filter((v: any) => v != null))];
      for (const tid of ids) {
        await this.businessDb(rel.junctionTable).insert({ [rel.leftFk]: physicalId, [rel.rightFk]: tid });
      }
    }
  }

  // ============================================================
  //  工作流生命周期钩子 (配置事务提交后调用)
  // ============================================================

  /**
   * 发起变更：准备工作版本行并置为审批起始步骤。
   * - UPDATE 草稿(0)：原地应用提案，置 status=initialStatus。
   * - UPDATE 冻结(100/-100)：复制当前 + 提案生成新版本行 (version=max+1)，置 status=initialStatus。
   * - INSERT：按提案创建首版 (version=1)，回填实例 target_record_id。
   */
  async beginChange(businessNo: string, initialStatus: number): Promise<any> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) return null;
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return null;
    const payload = safeJsonParse(instance.payload, {});
    const t = meta.mainTable.tableName;

    try {
      if (instance.action_type === 'INSERT') {
        const main = payload?.[t] || payload || {};
        const fields = this.mainBusinessFields(meta, main);
        const [newId] = await this.businessDb(t).insert({
          ...fields, logical_id: 0, version: 1, status: initialStatus,
          created_at: this.businessDb.fn.now(), updated_at: this.businessDb.fn.now(),
        });
        await this.businessDb(t).where('id', newId).update({ logical_id: newId });
        await this.applyProposal(meta, newId, payload);
        await this.configDb('sys_approval_instance').where({ business_no: businessNo })
          .update({ target_record_id: String(newId) });
        await this.configDb('sys_change_patch').where({ business_no: businessNo })
          .update({ target_record_id: String(newId) });
        console.log(`[Version] ${t} 新建单据 #${newId} 进入审批 (status=${initialStatus})`);
        return { logicalId: newId, physicalId: newId };
      }

      const logicalId = instance.target_record_id;
      if (!logicalId) return null;
      const cur = await this.currentRow(meta, logicalId);
      if (!cur) throw new NotFoundException(`单据不存在: ${logicalId}`);

      if (Number(cur.status) === 0) {
        // 草稿：原地应用提案并进入审批
        await this.applyProposal(meta, cur.id, payload);
        await this.businessDb(t).where('id', cur.id).update({ status: initialStatus, updated_at: this.businessDb.fn.now() });
        console.log(`[Version] ${t}#${logicalId} 草稿 v${cur.version} 进入审批 (status=${initialStatus})`);
        return { logicalId, physicalId: cur.id };
      }

      // 冻结：复制当前 + 提案 → 新版本行
      const nextVer = (await this.maxVersion(meta, logicalId)) + 1;
      const newId = await this.copyVersionRow(meta, cur.id, {
        logicalId, version: nextVer, status: initialStatus, mainOverrides: payload?.[t] || payload,
      });
      await this.applyProposal(meta, newId, payload);
      console.log(`[Version] ${t}#${logicalId} 冻结后变更 → 新版本 v${nextVer} 进入审批 (status=${initialStatus})`);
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

  /** 终审通过：工作版本行 status→100，登记版本，patch 置 APPLIED */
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
      await this.configDb('sys_change_patch').where({ business_no: businessNo }).update({ status: 'APPLIED', applied_at: this.configDb.fn.now() });
      console.log(`[Version] ${t}#${logicalId} 删除审批通过，已删除全部版本`);
      return { deleted: true };
    }

    const work = await this.workingRow(meta, logicalId);
    if (!work) return null;
    await this.businessDb(t).where('id', work.id).update({ status: 100, updated_at: this.businessDb.fn.now() });

    const patchRow = await this.configDb('sys_change_patch').where({ business_no: businessNo }).first();
    const patch = patchRow ? safeJsonParse(patchRow.patch, []) : [];
    const versionId = await this.registerVersion(meta, logicalId, work.version, {
      businessNo, patchId: patchRow?.id ?? null, changeSummary: this.summarize(patch),
      source: 'APPROVAL', operator: instance.submitter_id,
    });
    if (patchRow) {
      await this.configDb('sys_change_patch').where({ id: patchRow.id }).update({
        status: 'APPLIED', version_id: versionId, applied_at: this.configDb.fn.now(),
      });
    }
    console.log(`[Version] ${t}#${logicalId} 审批完结 → v${work.version} 冻结 (status=100)`);
    return { versionId, versionNo: work.version };
  }

  /** 驳回/撤回：工作版本行 status→-100，patch 置 REJECTED */
  async cancelChange(businessNo: string): Promise<void> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || !instance.target_record_id) return;
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return;
    const work = await this.workingRow(meta, instance.target_record_id);
    if (work) {
      await this.businessDb(meta.mainTable.tableName).where('id', work.id)
        .update({ status: -100, updated_at: this.businessDb.fn.now() });
    }
    await this.configDb('sys_change_patch').where({ business_no: businessNo }).update({ status: 'REJECTED' });
    console.log(`[Version] ${meta.mainTable.tableName}#${instance.target_record_id} 审批驳回 → v${work?.version} 取消 (status=-100)`);
  }

  /** 登记版本元数据 (幂等：同 entity+record+version 已存在则复用) */
  private async registerVersion(meta: any, logicalId: any, versionNo: number, info: {
    businessNo: string | null; patchId: number | null; changeSummary: string; source: string; operator: string;
  }): Promise<number> {
    const entity = meta.mainTable.tableName;
    const existing = await this.configDb('sys_document_version')
      .where({ target_entity: entity, target_record_id: String(logicalId), version_no: versionNo }).first();
    if (existing) return existing.id;
    const [id] = await this.configDb('sys_document_version').insert({
      module_id: meta.moduleId || meta.id,
      target_entity: entity,
      target_record_id: String(logicalId),
      version_no: versionNo,
      business_no: info.businessNo,
      patch_id: info.patchId,
      change_summary: info.changeSummary,
      source: info.source,
      operator: info.operator,
    });
    return id;
  }

  // ============================================================
  //  版本查询 / 还原
  // ============================================================

  /** 版本列表 (登记元数据 + 当前生效版本标记) */
  async listVersions(moduleId: string, recordId: any) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const rows = await this.configDb('sys_document_version')
      .where({ target_entity: entity, target_record_id: String(recordId) })
      .orderBy('version_no', 'desc');
    const cur = this.engineService.isVersioned(meta) ? await this.currentRow(meta, recordId) : null;
    return rows.map(r => ({
      id: r.id,
      versionNo: r.version_no,
      businessNo: r.business_no,
      patchId: r.patch_id,
      changeSummary: r.change_summary,
      source: r.source,
      operator: r.operator,
      createdAt: r.created_at,
      isCurrent: cur ? Number(cur.version) === Number(r.version_no) : false,
    }));
  }

  /** 版本详情：登记元数据 + 按 (logical_id, version) 走引擎查询业务行 (按角色脱敏) + 关联 patch */
  async getVersion(moduleId: string, recordId: any, versionNo: number, roleCode: string) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const row = await this.configDb('sys_document_version')
      .where({ target_entity: entity, target_record_id: String(recordId), version_no: versionNo }).first();
    if (!row) throw new NotFoundException(`版本不存在: v${versionNo}`);

    const withTables = [
      ...meta.subTables.map((s: any) => ({ tableName: s.tableName })),
      ...meta.relations.map((r: any) => ({ tableName: r.rightTable })),
    ];
    const document = await this.engineService.executeQueryPayload(
      moduleId, { id: recordId, version: versionNo, with: withTables } as any, roleCode || 'viewer',
    );
    const patchRow = row.patch_id
      ? await this.configDb('sys_change_patch').where({ id: row.patch_id }).first()
      : null;
    return {
      id: row.id,
      versionNo: row.version_no,
      businessNo: row.business_no,
      changeSummary: row.change_summary,
      source: row.source,
      operator: row.operator,
      createdAt: row.created_at,
      document: document || {},
      patch: patchRow ? safeJsonParse(patchRow.patch, []) : [],
    };
  }

  /**
   * 还原历史版本：前向操作——复制目标版本行 → 新版本 (status=100, source=RESTORE)，不破坏版本链。
   * 完整单据 (主表+明细+标签) 一并还原。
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
    if (cur && Number(cur.status) > 0 && Number(cur.status) < 100) {
      throw new BadRequestException('单据存在审批在途的变更，请先处理完毕再还原');
    }

    const nextVer = (await this.maxVersion(meta, recordId)) + 1;
    const newId = await this.copyVersionRow(meta, target.id, {
      logicalId: recordId, version: nextVer, status: 100,
    });
    const versionId = await this.registerVersion(meta, recordId, nextVer, {
      businessNo: null, patchId: null, changeSummary: `还原自 v${versionNo}`,
      source: 'RESTORE', operator: operator || 'admin',
    });
    console.log(`[Version] ${entity}#${recordId} 还原 v${versionNo} → 新版本 v${nextVer} (status=100)`);
    return { versionId, versionNo: nextVer, restoredFrom: versionNo, physicalId: newId };
  }
}

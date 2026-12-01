import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { Knex } from 'knex';
import { EngineService } from '../engine/engine.service';
import { ModulesService } from '../modules/modules.service';

/** 系统维护列：不参与业务变更对比与 patch */
const SYSTEM_COLUMNS = ['id', 'created_at', 'updated_at'];

const safeJsonParse = (str: any, def: any) => {
  try { return str ? JSON.parse(str) : def; } catch { return def; }
};

/**
 * 单据变更与版本服务 (平台职责)。
 * - sys_change_patch：独立的变更详情存储，结构化 field-level patch，审批通过后作为 patch 应用到单据。
 * - sys_document_version：每次审批通过生成一个新版本 (完整单据快照)，支持还原历史版本。
 */
@Injectable()
export class DocumentVersionService {
  constructor(
    @Inject('CONFIG_DB') private readonly configDb: Knex,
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

  /** 完整单据快照 (主表 + 子表 + 关联)，admin 视角未脱敏 */
  private async snapshotDocument(moduleId: string, recordId: any): Promise<Record<string, any>> {
    const meta = await this.getMeta(moduleId);
    const withTables = [
      ...meta.subTables.map((s: any) => ({ tableName: s.tableName })),
      ...meta.relations.map((r: any) => ({ tableName: r.rightTable })),
    ];
    const detail = await this.engineService.executeQueryPayload(
      moduleId, { id: recordId, with: withTables } as any, 'admin',
    );
    return detail || {};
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

  /**
   * 预备 patch (事务前调用：读元数据/基线，避免事务内读配置库死锁)。
   * 返回结构化 patch 与基线，供事务内落库。
   */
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
      // 兼容无独立 patch 的历史实例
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

  private async nextVersionNo(entity: string, recordId: any): Promise<number> {
    const row = await this.configDb('sys_document_version')
      .where({ target_entity: entity, target_record_id: String(recordId) })
      .max({ m: 'version_no' }).first();
    return Number(row?.m ?? 0) + 1;
  }

  /**
   * 审批通过后应用 patch 并生成新版本 (须在配置事务提交后调用)。
   * 仅写入 patch 中的变更字段；随后捕获完整单据快照作为新版本。
   */
  async applyApprovedChange(businessNo: string): Promise<any> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || instance.macro_status !== 99 || instance.action_type !== 'UPDATE' || !instance.target_record_id) {
      return null;
    }
    const patchRow = await this.configDb('sys_change_patch').where({ business_no: businessNo, status: 'PENDING' }).first();
    const patch = patchRow ? safeJsonParse(patchRow.patch, []) : [];

    try {
      // 应用 patch：仅变更字段落库 (无变更则跳过写入，仍生成版本标记审批生效)
      if (patch.length > 0) {
        const mainData: Record<string, any> = { id: instance.target_record_id };
        patch.forEach((p: any) => { mainData[p.field] = p.after; });
        await this.engineService.saveModuleRecord(
          instance.module_id, { [instance.target_entity]: mainData }, 'admin',
        );
      }

      // 生成新版本：完整单据快照
      const snapshot = await this.snapshotDocument(instance.module_id, instance.target_record_id);
      const versionNo = await this.nextVersionNo(instance.target_entity, instance.target_record_id);
      const [versionId] = await this.configDb('sys_document_version').insert({
        module_id: instance.module_id,
        target_entity: instance.target_entity,
        target_record_id: String(instance.target_record_id),
        version_no: versionNo,
        business_no: businessNo,
        patch_id: patchRow?.id ?? null,
        snapshot: JSON.stringify(snapshot),
        change_summary: this.summarize(patch),
        source: 'APPROVAL',
        operator: instance.submitter_id,
      });

      if (patchRow) {
        await this.configDb('sys_change_patch').where({ id: patchRow.id }).update({
          status: 'APPLIED', version_id: versionId, applied_at: this.configDb.fn.now(),
        });
      }
      console.log(`[Version] 单据 ${instance.target_entity}#${instance.target_record_id} 生成版本 v${versionNo} (审批 ${businessNo})`);
      return { versionId, versionNo };
    } catch (e) {
      console.error(`[Version] 流程 ${businessNo} 应用 patch/生成版本失败 (审批仍生效): ${(e as Error).message}`);
      return null;
    }
  }

  /** 版本列表 (不含完整快照) */
  async listVersions(moduleId: string, recordId: any) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const rows = await this.configDb('sys_document_version')
      .where({ module_id: moduleId, target_entity: entity, target_record_id: String(recordId) })
      .orderBy('version_no', 'desc');
    return rows.map(r => ({
      id: r.id,
      versionNo: r.version_no,
      businessNo: r.business_no,
      patchId: r.patch_id,
      changeSummary: r.change_summary,
      source: r.source,
      operator: r.operator,
      createdAt: r.created_at,
    }));
  }

  /** 版本详情 (完整快照 + 关联 patch) */
  async getVersion(moduleId: string, recordId: any, versionNo: number) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const row = await this.configDb('sys_document_version')
      .where({ module_id: moduleId, target_entity: entity, target_record_id: String(recordId), version_no: versionNo })
      .first();
    if (!row) throw new NotFoundException(`版本不存在: v${versionNo}`);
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
      snapshot: safeJsonParse(row.snapshot, {}),
      patch: patchRow ? safeJsonParse(patchRow.patch, []) : [],
    };
  }

  /**
   * 还原历史版本：前向操作——将历史快照应用为新的变更并生成新版本 (source=RESTORE)，
   * 不破坏版本链。完整单据 (主表+子表+关联) 一并还原。
   */
  async restoreVersion(moduleId: string, recordId: any, versionNo: number, operator: string) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const target = await this.getVersion(moduleId, recordId, versionNo);
    const targetSnap = target.snapshot || {};
    if (!targetSnap[entity]) throw new BadRequestException(`版本 v${versionNo} 快照缺少主表数据`);

    const currentSnap = await this.snapshotDocument(moduleId, recordId);
    const patch = this.computePatch(currentSnap[entity], targetSnap[entity], meta.mainTable.fields);

    // 应用历史快照 (剥离系统维护列，保留 id；子表/关联按快照级联还原)
    const restoreData: Record<string, any> = {};
    for (const [table, value] of Object.entries(targetSnap)) {
      if (table === entity) {
        const main = { ...(value as any) };
        SYSTEM_COLUMNS.forEach(c => { if (c !== 'id') delete main[c]; });
        main.id = recordId;
        restoreData[table] = main;
      } else {
        restoreData[table] = value;
      }
    }
    await this.engineService.saveModuleRecord(moduleId, restoreData, 'admin');

    const newSnapshot = await this.snapshotDocument(moduleId, recordId);
    const newVersionNo = await this.nextVersionNo(entity, recordId);
    const [versionId] = await this.configDb('sys_document_version').insert({
      module_id: moduleId,
      target_entity: entity,
      target_record_id: String(recordId),
      version_no: newVersionNo,
      business_no: null,
      patch_id: null,
      snapshot: JSON.stringify(newSnapshot),
      change_summary: `还原自 v${versionNo}` + (patch.length ? `（${this.summarize(patch)}）` : ''),
      source: 'RESTORE',
      operator: operator || 'admin',
    });
    console.log(`[Version] 单据 ${entity}#${recordId} 还原 v${versionNo} → 新版本 v${newVersionNo}`);
    return { versionId, versionNo: newVersionNo, restoredFrom: versionNo };
  }
}

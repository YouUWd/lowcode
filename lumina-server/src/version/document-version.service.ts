import { Injectable, Inject, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { Knex } from 'knex';
import { EngineService } from '../engine/engine.service';
import { ModulesService } from '../modules/modules.service';
import { DataChangeLogService } from '../audit/data-change-log.service';
import { PermissionsService } from '../permissions/permissions.service';

/** 系统维护列 / 生命周期列：不随提案直接写入 */
const SYSTEM_COLUMNS = ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at'];

/** 生命周期归档值：99 审批完结 / -99 取消 (与 workflow macro_status 对齐) */
const STATUS_FINALIZED = 99;
const STATUS_CANCELLED = -99;

const safeJsonParse = (str: any, def: any) => {
  try { return str ? JSON.parse(str) : def; } catch { return def; }
};

/**
 * 单据版本服务 (路线 A：业务表冗余版本行，业务库自包含)。
 * - 版本即业务表真实行 (orders.logical_id + version)，全链路复用引擎查询/脱敏/渲染。
 * - 字段级完整审计与版本出处统一记录在业务库 data_change_log (只存变更后值)。
 * - 生命周期由 orders.status 驱动：0 草稿 / (0,99) 审批步骤 / 99 审批完结 / -99 取消。
 *   99 与 -99 即「归档」冻结禁改；草稿首次提交原地进入审批，冻结后再变更复制新版本行、老行归档。
 */
@Injectable()
export class DocumentVersionService {
  constructor(
    @Inject('CONFIG_DB') private readonly configDb: Knex,
    @Inject('BUSINESS_DB') private readonly businessDb: Knex,
    private readonly engineService: EngineService,
    private readonly modulesService: ModulesService,
    private readonly changeLog: DataChangeLogService,
    private readonly permissionsService: PermissionsService,
  ) {}

  private async getMeta(moduleId: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta || !meta.mainTable) {
      throw new NotFoundException(`模块或主表不存在: ${moduleId}`);
    }
    return meta;
  }

  /** 变更对比 (审批人查看修改前→修改后)：以流程实例 baseline + payload 为准，按角色脱敏 + 漂移检测 */
  async getChangeSet(businessNo: string, roleCode: string) {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException(`流程实例不存在: ${businessNo}`);
    const baseline = safeJsonParse(instance.baseline, null);
    const proposed = safeJsonParse(instance.payload, {});
    const changeSet = await this.engineService.getChangeSet(
      instance.module_id, instance.target_record_id, baseline, proposed, roleCode || 'viewer',
    );
    const patchStatus = instance.macro_status === 1 ? 'PENDING' : instance.macro_status === 99 ? 'APPLIED' : 'REJECTED';
    return {
      businessNo,
      actionType: instance.action_type,
      reason: instance.reason,
      macroStatus: instance.macro_status,
      patchId: null,
      patchStatus,
      ...changeSet,
    };
  }

  // ============================================================
  //  版本行操作 (业务库)
  // ============================================================

  private async completedEffect(jobId?: string, db: Knex | Knex.Transaction = this.businessDb): Promise<any | null> {
    if (!jobId) return null;
    const row = await db('workflow_sync_effect').where('job_id', jobId).first();
    return row ? JSON.parse(row.result) : null;
  }

  private async saveEffect(jobId: string | undefined, result: any, trx: Knex.Transaction) {
    if (jobId) await trx('workflow_sync_effect').insert({ job_id: jobId, result: JSON.stringify(result) });
  }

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
    logicalId: any; version: number; status: number; mainOverrides?: Record<string, any>; childIds?: Map<string, Map<string, any>>;
  }, db: Knex | Knex.Transaction): Promise<number> {
    const t = meta.mainTable.tableName;
    const src = await db(t).where('id', srcPhysicalId).first();
    if (!src) throw new NotFoundException(`源版本行不存在: ${srcPhysicalId}`);
    const business = this.mainBusinessFields(meta, src);
    const overrides = this.mainBusinessFields(meta, opts.mainOverrides || {});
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

    const reused = await db('document_deleted_version').where({ root_table: t, root_id: newId }).first();
    if (reused) throw new BadRequestException('新版本物理 ID 与已删除版本冲突，拒绝复用审计身份');

    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      const children = await db(sub.tableName).where(sub.foreignKey, srcPhysicalId);
      for (const child of children) {
        const row: Record<string, any> = { [sub.foreignKey]: newId, logical_id: child.logical_id };
        for (const f of sub.fields) {
          if (f.columnName === 'id' || f.columnName === 'logical_id' || f.columnName === sub.foreignKey) continue;
          if (child[f.columnName] !== undefined) row[f.columnName] = child[f.columnName];
        }
        const [childId] = await db(sub.tableName).insert(row);
        if (opts.childIds) {
          if (!opts.childIds.has(sub.tableName)) opts.childIds.set(sub.tableName, new Map());
          opts.childIds.get(sub.tableName)!.set(String(child.id), childId);
        }
      }
    }
    for (const rel of meta.relations) {
      const links = await db(rel.junctionTable).where(rel.leftFk, srcPhysicalId);
      for (const link of links) {
        await db(rel.junctionTable).insert({ [rel.leftFk]: newId, [rel.rightFk]: link[rel.rightFk], logical_id: link.logical_id });
      }
    }
    return newId;
  }

  /** 映射来源明细到刚克隆的明细；禁止跨版本或其他单据的 ID。 */
  private translateClonedChildren(meta: any, src: any, mapping: Map<string, Map<string, any>>) {
    const out = { ...src };
    for (const sub of meta.subTables) {
      if (!Array.isArray(src[sub.tableName])) continue;
      const ids = mapping.get(sub.tableName) || new Map();
      out[sub.tableName] = src[sub.tableName].map((item: any) => {
        if (item.id === undefined || item.id === null) return { ...item };
        const newId = ids.get(String(item.id));
        if (newId === undefined) throw new BadRequestException(`明细 [${sub.tableName}] 不属于来源版本: ${item.id}`);
        return { ...item, id: newId };
      });
    }
    return out;
  }

  /** clone 后按实际映射对齐快照，不按内容或排序猜测。 */
  private alignCloneSnapshot(before: any, mapping: Map<string, Map<string, any>>) {
    const subs: Record<string, any[]> = {};
    for (const [table, rows] of Object.entries(before.subs || {})) {
      const ids = mapping.get(table);
      subs[table] = (rows as any[]).map(row => ({ ...row, id: ids?.get(String(row.id)) ?? row.id }));
    }
    return { ...before, subs };
  }

  /** 新版本独立展示需要只读比较基线；快照不作为审计事件展示。 */
  private async saveVersionBaseline(meta: any, before: any, physicalId: any, db: Knex | Knex.Transaction) {
    const subs: Record<string, any[]> = {};
    const junctions: Record<string, any[]> = {};
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      const current = await db(sub.tableName).where(sub.foreignKey, physicalId);
      const byLogical = new Map(current.map((row: any) => [String(row.logical_id ?? row.id), row.id]));
      subs[sub.tableName] = (before?.subs?.[sub.tableName] || []).map((row: any) => ({
        ...row, id: byLogical.get(String(row.logical_id ?? row.id)) ?? row.id,
      }));
    }
    for (const rel of meta.relations) {
      const current = await db(rel.junctionTable).where(rel.leftFk, physicalId);
      const byTarget = new Map(current.map((row: any) => [String(row[rel.rightFk]), row.id]));
      junctions[rel.junctionTable] = (before?.junctions?.[rel.junctionTable] || []).map((row: any) => ({
        ...row, id: byTarget.get(String(row[rel.rightFk])) ?? row.id,
      }));
    }
    await db('document_version_baseline').insert({ root_table: meta.mainTable.tableName, root_id: physicalId, snapshot: JSON.stringify({ main: before?.main || {}, subs, junctions }) });
  }

  /** 将提案 payload 的主表业务字段 (+ 可选明细/标签) 应用到指定物理行。db 为调用方事务。 */
  private async applyProposal(meta: any, physicalId: any, payload: any, db: Knex | Knex.Transaction) {
    const t = meta.mainTable.tableName;
    const main = payload?.[t] || payload || {};
    const fields = this.mainBusinessFields(meta, main);
    await this.engineService.validateReferenceValues(meta, fields, db);
    if (Object.keys(fields).length > 0) {
      await db(t).where('id', physicalId).update({ ...fields, updated_at: db.fn.now() });
    }
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      if (main[sub.tableName] === undefined) continue;
      const incoming = main[sub.tableName] || [];
      // 所有携带 ID 的行必须属于本父行，复制时调用方已转换来源 ID。
      const existing = await db(sub.tableName).where(sub.foreignKey, physicalId).select('id');
      const existingIds = new Set(existing.map((r: any) => String(r.id)));
      const incomingIds = incoming.map((i: any) => i.id).filter((v: any) => v != null).map(String);
      if (new Set(incomingIds).size !== incomingIds.length || incomingIds.some((id: string) => !existingIds.has(id))) {
        throw new BadRequestException(`明细 [${sub.tableName}] 不属于当前单据或重复`);
      }
      const toDelete = existing.filter((row: any) => !incomingIds.includes(String(row.id))).map((row: any) => row.id);
      if (toDelete.length > 0) await db(sub.tableName).where(sub.foreignKey, physicalId).whereIn('id', toDelete).delete();
      for (const item of incoming) {
        const row: Record<string, any> = { [sub.foreignKey]: physicalId };
        for (const f of sub.fields) {
          if (f.columnName === 'id' || f.columnName === 'logical_id' || f.columnName === sub.foreignKey) continue;
          if (item[f.columnName] !== undefined) row[f.columnName] = item[f.columnName];
        }
        if (item.id != null && existingIds.has(String(item.id))) {
          await db(sub.tableName).where('id', item.id).where(sub.foreignKey, physicalId).update(row);
        } else {
          await db(sub.tableName).insert(row);
        }
      }
    }
    for (const rel of meta.relations) {
      if (main[rel.rightTable] === undefined) continue;
      const ids = [...new Set((main[rel.rightTable] || []).map((r: any) => r.id).filter((v: any) => v != null))];
      const links = await db(rel.junctionTable).where(rel.leftFk, physicalId);
      const wanted = new Set(ids.map(String));
      const present = new Set(links.map((link: any) => String(link[rel.rightFk])));
      const removed = links.filter((link: any) => !wanted.has(String(link[rel.rightFk]))).map((link: any) => link.id);
      if (removed.length) await db(rel.junctionTable).where(rel.leftFk, physicalId).whereIn('id', removed).delete();
      for (const tid of ids) if (!present.has(String(tid))) {
        await db(rel.junctionTable).insert({ [rel.leftFk]: physicalId, [rel.rightFk]: tid });
      }
    }
  }

  /** 审计在调用方业务事务内写入，失败回滚业务操作。 */
  private async auditChange(meta: any, rootId: any, before: any, afterPhysicalId: any, newStatus: number, ctx: any, trx: Knex.Transaction, identity: any) {
    const after = await this.changeLog.snapshot(meta, afterPhysicalId, trx);
    await this.changeLog.logDiff(meta, rootId, before, after, afterPhysicalId, ctx, trx, identity);
    await this.changeLog.logStatus(meta, rootId, afterPhysicalId, newStatus, ctx, trx, identity);
  }

  /** 审批动作上下文 (取最近一条审批日志：操作人/节点名/通过或驳回) */
  private async approvalCtx(businessNo: string): Promise<any> {
    const last = await this.configDb('sys_approval_log').where({ business_no: businessNo }).orderBy('id', 'desc').first();
    const action = last?.action_type;
    const suffix = action === 'pass' ? '通过' : action === 'reject' ? '驳回' : action === 'resubmit' ? '重新提交' : (action || '');
    const label = last?.node_name ? `${last.node_name}-${suffix}` : '审批';
    return { operatorCode: last?.operator, source: 'approval', refId: last ? String(last.id) : businessNo, label };
  }

  // ============================================================
  //  工作流生命周期钩子 (配置事务提交后调用)
  // ============================================================

  /**
   * 发起变更：准备工作版本行并置为审批起始步骤，同时字段级审计 (source=submit)。
   * - UPDATE 草稿(0)：原地应用提案 (不产生冗余版本)。
   * - UPDATE 归档(99/-99)：复制当前 + 提案生成新版本行 (version=max+1)，老行归档为历史。
   * - INSERT：按提案创建首版 (version=1)，回填实例 target_record_id。
   */
  async beginChange(businessNo: string, initialStatus: number, jobId?: string): Promise<any> {
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException('流程不存在');
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return null;
    const payload = safeJsonParse(instance.payload, {});
    const t = meta.mainTable.tableName;
    const mainPayload = payload?.[t] || payload || {};
    const submitCtx = { operatorCode: instance.submitter_id, source: 'submit', refId: businessNo, label: '提交变更审批' };
    const identity = await this.changeLog.resolveIdentity(submitCtx.operatorCode);
    const creatorId = await this.engineService.explicitCreatorId(instance.submitter_id);
    if (creatorId == null) throw new BadRequestException('提交人员未登记，无法确认单据创建人');
    const completed = await this.completedEffect(jobId);
    if (completed) {
      if (instance.action_type === 'INSERT') await this.configDb('sys_approval_instance').where({ business_no: businessNo }).update({ target_record_id: String(completed.logicalId) });
      return completed;
    }

    try {
      if (instance.action_type === 'INSERT') {
        let newId: any;
        await this.businessDb.transaction(async (trx) => {
          const previous = await this.completedEffect(jobId, trx);
          if (previous) { newId = previous.physicalId; return; }
          const fields = this.mainBusinessFields(meta, mainPayload);
          [newId] = await trx(t).insert({
            ...fields, logical_id: 0, version: 1, status: initialStatus,
            created_at: trx.fn.now(), updated_at: trx.fn.now(),
          });
          const reused = await trx('document_deleted_version').where('root_table', t)
            .andWhere(q => q.where('root_id', newId).orWhere('logical_id', newId)).first();
          if (reused) throw new BadRequestException('新行 ID 与已删除版本冲突，拒绝复用审计身份');
          await trx(t).where('id', newId).update({ logical_id: newId });
          await trx('document_creator').insert({ root_table: t, logical_id: newId, creator_user_id: creatorId, creator_source: 'actual' });
          await this.applyProposal(meta, newId, payload, trx);
          await this.auditChange(meta, newId, { main: {}, subs: {}, junctions: {} }, newId, initialStatus, submitCtx, trx, identity);
          await this.saveEffect(jobId, { logicalId: newId, physicalId: newId, version: 1 }, trx);
        });
        await this.configDb('sys_approval_instance').where({ business_no: businessNo })
          .update({ target_record_id: String(newId) });
        console.log(`[Version] ${t} 新建单据 #${newId} 进入审批 (status=${initialStatus})`);
        return { logicalId: newId, physicalId: newId, version: 1 };
      }

      const logicalId = instance.target_record_id;
      if (!logicalId) throw new BadRequestException('流程缺少目标单据');
      const cur = await this.currentRow(meta, logicalId);
      if (!cur) throw new NotFoundException(`单据不存在: ${logicalId}`);
      if (Number(cur.status) > 0 && Number(cur.status) < STATUS_FINALIZED) throw new BadRequestException('单据审批在途，请勿重复提交');

      if (Number(cur.status) === 0) {
        // 草稿：原地应用提案并进入审批 (不产生新版本)
        await this.businessDb.transaction(async (trx) => {
          if (await this.completedEffect(jobId, trx)) return;
          await this.claimOrVerifyCreator(trx, t, logicalId, creatorId);
          const latest = await trx(t).where('logical_id', logicalId).where('status', '<>', STATUS_CANCELLED).orderBy('version', 'desc').first();
          if (!latest || String(latest.id) !== String(cur.id) || Number(latest.status) !== 0) throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
          const before = await this.changeLog.snapshot(meta, cur.id, trx);
          await this.applyProposal(meta, cur.id, payload, trx);
          await trx(t).where('id', cur.id).update({ status: initialStatus, updated_at: trx.fn.now() });
          await this.auditChange(meta, logicalId, before, cur.id, initialStatus, submitCtx, trx, identity);
          await this.saveEffect(jobId, { logicalId, physicalId: cur.id, version: cur.version }, trx);
        });
        console.log(`[Version] ${t}#${logicalId} 草稿 v${cur.version} 进入审批 (status=${initialStatus})`);
        return { logicalId, physicalId: cur.id, version: cur.version };
      }

      // 归档 (99/-99)：复制当前 + 提案 → 新版本行，老行归档为历史
      let nextVer = 0;
      let newId: any;
      const childIds = new Map<string, Map<string, any>>();
      await this.businessDb.transaction(async (trx) => {
        const previous = await this.completedEffect(jobId, trx);
        if (previous) { newId = previous.physicalId; nextVer = previous.version; return; }
        await this.claimOrVerifyCreator(trx, t, logicalId, creatorId);
        const latest = await trx(t).where('logical_id', logicalId).where('status', '<>', STATUS_CANCELLED).orderBy('version', 'desc').first();
        if (!latest || String(latest.id) !== String(cur.id) || Number(latest.status) !== Number(cur.status)) throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
        const before = await this.changeLog.snapshot(meta, cur.id, trx);
        const max = await trx(t).where('logical_id', logicalId).max({ m: 'version' }).first();
        nextVer = Number(max?.m ?? 0) + 1;
        newId = await this.copyVersionRow(meta, cur.id, {
          logicalId, version: nextVer, status: initialStatus, mainOverrides: mainPayload, childIds,
        }, trx);
        await this.saveVersionBaseline(meta, before, newId, trx);
        const translated = this.translateClonedChildren(meta, mainPayload, childIds);
        await this.applyProposal(meta, newId, payload?.[t] ? { ...payload, [t]: translated } : translated, trx);
        await this.auditChange(meta, logicalId, this.alignCloneSnapshot(before, childIds), newId, initialStatus, submitCtx, trx, identity);
        await this.saveEffect(jobId, { logicalId, physicalId: newId, version: nextVer }, trx);
      });
      console.log(`[Version] ${t}#${logicalId} 归档后变更 → 新版本 v${nextVer} 进入审批 (status=${initialStatus})`);
      return { logicalId, physicalId: newId, version: nextVer };
    } catch (e) {
      console.error(`[Version] 流程 ${businessNo} 发起变更失败: ${(e as Error).message}`);
      throw e;
    }
  }

  /** 首次提交的虚拟创建人和业务变更同事务落库；已登记的创建人不可被覆盖。 */
  private async claimOrVerifyCreator(trx: Knex.Transaction, rootTable: string, logicalId: any, creatorId: number) {
    await trx('document_creator').insert({ root_table: rootTable, logical_id: logicalId, creator_user_id: creatorId, creator_source: 'virtual_claim' })
      .onConflict(['root_table', 'logical_id']).ignore();
    await trx('document_creator').where({ root_table: rootTable, logical_id: logicalId }).whereNull('creator_user_id')
      .update({ creator_user_id: creatorId, creator_source: 'virtual_claim' });
    const owner = await trx('document_creator').where({ root_table: rootTable, logical_id: logicalId }).first();
    if (!owner || Number(owner.creator_user_id) !== Number(creatorId)) throw new ForbiddenException('仅单据创建人可以提交');
  }

  /**
   * 审批中编辑：当前审批节点相关人员 (有编辑权限) 修改在途提案 → 应用到工作版本行 (主表+明细+标签)，
   * 字段级审计 (source=approval、label=节点名-编辑)。**不推进节点、不改 status**，编辑后的值待下一节点确认。
   * 调用方 (WorkflowService) 已完成「当前节点指派对象」鉴权，并随后合并更新实例 payload。
   */
  async applyInFlightEdit(businessNo: string, payload: any, ctx: { operatorCode: string; label: string; refId: string }, jobId?: string): Promise<any> {
    const completed = await this.completedEffect(jobId);
    if (completed) return completed;
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException(`流程实例不存在: ${businessNo}`);
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) throw new BadRequestException('非版本化模块不支持审批中编辑');
    const logicalId = instance.target_record_id;
    if (!logicalId) throw new BadRequestException('流程缺少目标单据');
    const work = await this.workingRow(meta, logicalId);
    if (!work) throw new NotFoundException(`工作版本行不存在: ${logicalId}`);
    const st = Number(work.status);
    if (!(st >= 0 && st < STATUS_FINALIZED)) throw new BadRequestException('单据不在审批在途状态，无法编辑');

    const identity = await this.changeLog.resolveIdentity(ctx.operatorCode);
    await this.businessDb.transaction(async (trx) => {
      if (await this.completedEffect(jobId, trx)) return;
      const latest = await trx(meta.mainTable.tableName).where('logical_id', logicalId).orderBy('version', 'desc').first();
      if (!latest || String(latest.id) !== String(work.id) || Number(latest.status) !== st) throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
      const before = await this.changeLog.snapshot(meta, work.id, trx);
      await this.applyProposal(meta, work.id, payload, trx);
      const after = await this.changeLog.snapshot(meta, work.id, trx);
      await this.changeLog.logDiff(meta, logicalId, before, after, work.id, {
        operatorCode: ctx.operatorCode, source: 'approval', refId: ctx.refId, label: ctx.label,
      }, trx, identity);
      await this.saveEffect(jobId, { logicalId, physicalId: work.id, version: work.version, status: st }, trx);
    });
    console.log(`[Version] ${meta.mainTable.tableName}#${logicalId} 审批中编辑 v${work.version} (status=${st} 不变)`);
    return { logicalId, physicalId: work.id, version: work.version, status: st };
  }

  private async updateStatusWithAudit(meta: any, logicalId: any, work: any, status: number, ctx: any, jobId?: string) {
    const identity = await this.changeLog.resolveIdentity(ctx.operatorCode);
    await this.businessDb.transaction(async trx => {
      if (await this.completedEffect(jobId, trx)) return;
      const latest = await trx(meta.mainTable.tableName).where('logical_id', logicalId).orderBy('version', 'desc').first();
      if (!latest || String(latest.id) !== String(work.id) || Number(latest.status) !== Number(work.status)) throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
      await trx(meta.mainTable.tableName).where('id', work.id).update({ status, updated_at: trx.fn.now() });
      await this.changeLog.logStatus(meta, logicalId, work.id, status, ctx, trx, identity);
      await this.saveEffect(jobId, { physicalId: work.id, status }, trx);
    });
  }

  /** 审批在途：推进工作版本行 status 到当前审批步骤，并记录 status 变迁 */
  async advanceStatus(businessNo: string, stepStatus: number, jobId?: string): Promise<void> {
    if (await this.completedEffect(jobId)) return;
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException('流程不存在');
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return;
    if (!instance.target_record_id) throw new BadRequestException('流程缺少目标单据，不能确认同步完成');
    const work = await this.workingRow(meta, instance.target_record_id);
    if (!work) throw new NotFoundException('流程对应的业务版本不存在');
    if (work) {
      await this.updateStatusWithAudit(meta, instance.target_record_id, work, stepStatus, await this.approvalCtx(businessNo), jobId);
    }
  }

  /** 终审通过：工作版本行 status→99 (归档)，记录 status 变迁 */
  async finalizeChange(businessNo: string, jobId?: string): Promise<any> {
    const previous = await this.completedEffect(jobId);
    if (previous) return previous;
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance || instance.macro_status !== 99) throw new BadRequestException('流程状态不允许完成归档同步');
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return null;
    const logicalId = instance.target_record_id;
    if (!logicalId) throw new BadRequestException('流程缺少目标单据，不能确认同步完成');
    const t = meta.mainTable.tableName;

    // DELETE：审批通过后删除全部版本 (引擎删除时写 deleted 审计，携带审批身份)
    if (instance.action_type === 'DELETE') {
      await this.engineService.deleteModuleRecord(instance.module_id, logicalId, await this.approvalCtx(businessNo), jobId);
      console.log(`[Version] ${t}#${logicalId} 删除审批通过，已删除全部版本`);
      return { deleted: true };
    }

    const work = await this.workingRow(meta, logicalId);
    if (!work) throw new NotFoundException('流程对应的业务版本不存在');
    await this.updateStatusWithAudit(meta, logicalId, work, STATUS_FINALIZED, await this.approvalCtx(businessNo), jobId);
    console.log(`[Version] ${t}#${logicalId} 审批完结 → v${work.version} 归档 (status=${STATUS_FINALIZED})`);
    return { versionNo: work.version };
  }

  /** 驳回/撤回：工作版本行 status→-99 (取消归档)，记录 status 变迁 */
  async cancelChange(businessNo: string, jobId?: string): Promise<void> {
    if (await this.completedEffect(jobId)) return;
    const instance = await this.configDb('sys_approval_instance').where({ business_no: businessNo }).first();
    if (!instance) throw new NotFoundException('流程不存在');
    const meta = await this.getMeta(instance.module_id);
    if (!this.engineService.isVersioned(meta)) return;
    if (!instance.target_record_id) throw new BadRequestException('流程缺少目标单据，不能确认同步完成');
    const work = await this.workingRow(meta, instance.target_record_id);
    if (!work) throw new NotFoundException('流程对应的业务版本不存在');
    if (work) {
      await this.updateStatusWithAudit(meta, instance.target_record_id, work, STATUS_CANCELLED, await this.approvalCtx(businessNo), jobId);
    }
    console.log(`[Version] ${meta.mainTable.tableName}#${instance.target_record_id} 审批驳回 → v${work?.version} 取消归档 (status=${STATUS_CANCELLED})`);
  }

  // ============================================================
  //  版本查询 / 还原
  // ============================================================

  /** 解析 new_value (JSON) 为展示值 */
  private fmtVal(v: any): string {
    if (v === null || v === undefined) return '空';
    try {
      const parsed = JSON.parse(v);
      return (parsed === null || parsed === undefined || parsed === '') ? '空' : String(parsed);
    } catch { return String(v); }
  }

  /** 版本列表：业务表全部版本行 + data_change_log 主表变更元数据 + 当前生效版本标记 */
  async listVersions(moduleId: string, recordId: any, roleCode = 'viewer') {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);
    const rows = await this.businessDb(entity)
      .where('logical_id', recordId).orderBy('version', 'desc')
      .select('id', 'version', 'status', 'created_at', 'updated_at');
    const logs = await this.businessDb('data_change_log')
      .where({ root_table: entity, table_name: entity }).whereIn('root_id', rows.map((r: any) => r.id))
      .whereNotExists(this.businessDb('audit_root_unresolved').select(this.businessDb.raw('1'))
        .whereRaw('audit_root_unresolved.log_id = data_change_log.id'));
    const byPhysical = new Map<any, any[]>();
    logs.forEach((l: any) => {
      if (!byPhysical.has(l.record_id)) byPhysical.set(l.record_id, []);
      byPhysical.get(l.record_id)!.push(l);
    });
    const opIds = [...new Set(logs.map((l: any) => l.operator_id).filter((v: any) => v != null))];
    const roleIds = [...new Set(logs.map((l: any) => l.role_id).filter((v: any) => v != null))];
    const users = opIds.length ? await this.configDb('sys_user').whereIn('id', opIds) : [];
    const roles = roleIds.length ? await this.configDb('role').whereIn('id', roleIds) : [];
    const userMap = new Map(users.map((u: any) => [u.id, u.name]));
    const roleMap = new Map(roles.map((r: any) => [r.id, r.name]));
    const fieldLabel = (col: string) => meta.mainTable.fields.find((f: any) => f.columnName === col)?.label || col;
    const cur = this.engineService.isVersioned(meta) ? await this.currentRow(meta, recordId) : null;

    return rows.map((r: any) => {
      const entries = byPhysical.get(r.id) || [];
      const nonStatus = entries.filter((e: any) => e.field_name !== 'status' && e.field_name !== 'deleted' &&
        this.permissionsService.hasReadPermission(roleCode, e.table_name, e.field_name, permMap));
      const summary = nonStatus.map((e: any) => `${fieldLabel(e.field_name)}: ${this.fmtVal(e.new_value)}`).join('；');
      const isRestore = entries.some((e: any) => (e.label || '').startsWith('还原'));
      const submitRefs = [...new Set(entries.filter((e: any) => e.source === 'submit' && e.ref_id).map((e: any) => e.ref_id))];
      const firstOp = entries[0];
      return {
        id: r.id,
        versionNo: r.version,
        status: r.status,
        businessNo: submitRefs.length === 1 ? submitRefs[0] : null,
        businessNoAmbiguous: submitRefs.length > 1,
        changeSummary: summary || (Number(r.version) === 1 ? '初始版本' : ''),
        source: isRestore ? 'RESTORE' : (entries.length ? 'APPROVAL' : 'INITIAL'),
        operator: firstOp ? (userMap.get(firstOp.operator_id) ?? roleMap.get(firstOp.role_id) ?? null) : null,
        createdAt: r.created_at,
        isCurrent: cur ? Number(cur.version) === Number(r.version) : false,
      };
    });
  }

  /** 版本详情：按 (logical_id, version) 走引擎查询业务行 (按角色脱敏) + 该版本主表变更记录 */
  async getVersion(moduleId: string, recordId: any, versionNo: number, roleCode: string) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    const physRow = await this.businessDb(entity).where({ logical_id: recordId, version: versionNo }).first();
    if (!physRow) throw new NotFoundException(`版本不存在: v${versionNo}`);
    const withTables = [
      ...meta.subTables.map((s: any) => ({ tableName: s.tableName })),
      ...meta.relations.map((r: any) => ({ tableName: r.rightTable })),
    ];
    const document = await this.engineService.executeQueryPayload(
      moduleId, { id: recordId, version: versionNo, with: withTables } as any, roleCode || 'viewer',
    );
    const changes = await this.changeLog.getRecordChanges(moduleId, recordId, roleCode || 'viewer', physRow.id);
    const nonStatus = changes.filter((c: any) => c.fieldName !== 'status' && c.fieldName !== 'deleted');
    const fieldLabel = (col: string) => meta.mainTable.fields.find((f: any) => f.columnName === col)?.label || col;
    const summary = nonStatus.map((c: any) => `${fieldLabel(c.fieldName)}: ${c.newValue ?? '空'}`).join('；');
    const isRestore = changes.some((c: any) => (c.label || '').startsWith('还原'));
    return {
      versionNo,
      status: physRow.status,
      businessNo: changes.find((c: any) => c.source === 'submit')?.refId ?? null,
      changeSummary: summary || (Number(versionNo) === 1 ? '初始版本' : ''),
      source: isRestore ? 'RESTORE' : (changes.length ? 'APPROVAL' : 'INITIAL'),
      operator: changes[0]?.operator ?? null,
      createdAt: physRow.created_at,
      document,
      changes,
    };
  }

  /**
   * 保存变更草稿：把「冻结单据的变更副本」落成一个 status=0 的草稿新版本，**不发起审批**。
   * 使「保存」与「提交审批」彻底拆分：先保存草稿 (可反复编辑)，再单独提交审批。
   * - 当前已是草稿 (0)：直接走引擎标准保存 (原地更新)。
   * - 当前已归档 (99/-99)：复制当前版本 → 新版本 (status=0)，再走引擎标准保存应用编辑值。
   * - 审批在途 (0,99)：拒绝 (应在审批中编辑保存)。
   * 编辑值一律交给引擎 saveModuleRecord 应用，复用其列级写权限校验、唯一性校验与字段级审计 (source=save)；
   * 复制、编辑、基线和审计在同一个业务事务内，失败时回滚，不会误删并发写入。
   */
  async saveChangeDraft(moduleId: string, recordId: any, payload: any, operator?: string, roleCode?: string) {
    const meta = await this.getMeta(moduleId);
    if (!this.engineService.isVersioned(meta)) throw new BadRequestException('该模块未启用版本化');
    await this.engineService.assertNoPendingSync(moduleId, recordId);
    const t = meta.mainTable.tableName;
    const cur = await this.currentRow(meta, recordId);
    if (!cur) throw new NotFoundException(`单据不存在: ${recordId}`);
    const st = Number(cur.status);
    if (st > 0 && st < STATUS_FINALIZED) {
      throw new BadRequestException('单据审批在途，请在审批中编辑保存，或等待审批结束');
    }

    const src = payload?.[t] || payload || {};
    let draftId: any = cur.id;
    let createdVersion: number | null = null;
    const savePayload = (mapped: any) => {
      const data: Record<string, any> = { [t]: { ...mapped, id: recordId } };
      for (const sub of meta.subTables) if (mapped[sub.tableName] !== undefined) data[sub.tableName] = mapped[sub.tableName];
      for (const rel of meta.relations) if (mapped[rel.rightTable] !== undefined) data[rel.rightTable] = mapped[rel.rightTable];
      return data;
    };
    if (st === 0) {
      await this.engineService.saveModuleRecord(moduleId, savePayload(src), roleCode || 'admin', operator);
    } else {
      // 复制、基线、用户编辑和审计共享一个业务库事务；失败时全部回滚。
      await this.businessDb.transaction(async trx => {
        const latest = await trx(t).where('logical_id', recordId).where('status', '<>', STATUS_CANCELLED).orderBy('version', 'desc').first();
        if (!latest || String(latest.id) !== String(cur.id) || Number(latest.status) !== st) {
          throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
        }
        const beforeClone = await this.changeLog.snapshot(meta, cur.id, trx);
        const max = await trx(t).where('logical_id', recordId).max({ m: 'version' }).first();
        const nextVer = Number(max?.m ?? 0) + 1;
        const childIds = new Map<string, Map<string, any>>();
        draftId = await this.copyVersionRow(meta, cur.id, { logicalId: recordId, version: nextVer, status: 0, childIds }, trx);
        await this.saveVersionBaseline(meta, beforeClone, draftId, trx);
        const mapped = this.translateClonedChildren(meta, src, childIds);
        await this.engineService.saveModuleRecord(moduleId, savePayload(mapped), roleCode || 'admin', operator, trx);
        createdVersion = nextVer;
      });
    }

    const row = await this.businessDb(t).where('id', draftId).first();
    console.log(`[Version] ${t}#${recordId} 保存变更草稿 v${row?.version} (status=0，未提交审批)`);
    return { logicalId: Number(recordId), physicalId: draftId, versionNo: row?.version ?? null, created: createdVersion !== null };
  }

  /**
   * 还原历史版本：前向操作——复制目标版本行 → 新版本 (status=99 归档, source=RESTORE)，不破坏版本链。
   * 完整单据 (主表+明细+标签) 一并还原；字段级审计记录还原带来的变化。
   */
  async restoreVersion(moduleId: string, recordId: any, versionNo: number, operator: string) {
    const meta = await this.getMeta(moduleId);
    const entity = meta.mainTable.tableName;
    if (!this.engineService.isVersioned(meta)) {
      throw new BadRequestException('该模块未启用版本化');
    }
    await this.engineService.assertNoPendingSync(moduleId, recordId);
    await this.engineService.assertNoActiveWorkflow(moduleId, recordId);
    const target = await this.businessDb(entity).where({ logical_id: recordId, version: versionNo }).first();
    if (!target) throw new NotFoundException(`版本不存在: v${versionNo}`);

    const cur = await this.currentRow(meta, recordId);
    if (cur && Number(cur.status) > 0 && Number(cur.status) < STATUS_FINALIZED) {
      throw new BadRequestException('单据存在审批在途的变更，请先处理完毕再还原');
    }
    const ctx = { operatorCode: operator, source: 'approval', refId: null, label: `还原自 v${versionNo}` };
    const identity = await this.changeLog.resolveIdentity(operator);
    let nextVer = 0;
    let newId: any;
    await this.businessDb.transaction(async (trx) => {
      const latest = await trx(entity).where('logical_id', recordId).where('status', '<>', STATUS_CANCELLED).orderBy('version', 'desc').first();
      if ((latest?.id ?? null) !== (cur?.id ?? null) || (latest && Number(latest.status) !== Number(cur.status))) throw new BadRequestException('单据版本或状态已变化，请刷新后重试');
      const before = cur ? await this.changeLog.snapshot(meta, cur.id, trx) : { main: {}, subs: {}, junctions: {} };
      const max = await trx(entity).where('logical_id', recordId).max({ m: 'version' }).first();
      nextVer = Number(max?.m ?? 0) + 1;
      newId = await this.copyVersionRow(meta, target.id, {
        logicalId: recordId, version: nextVer, status: STATUS_FINALIZED,
      }, trx);
      await this.saveVersionBaseline(meta, before, newId, trx);
      await this.auditChange(meta, recordId, before, newId, STATUS_FINALIZED, ctx, trx, identity);
    });
    console.log(`[Version] ${entity}#${recordId} 还原 v${versionNo} → 新版本 v${nextVer} (status=${STATUS_FINALIZED})`);
    return { versionNo: nextVer, restoredFrom: versionNo, physicalId: newId };
  }
}

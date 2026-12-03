import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { Knex } from 'knex';
import { ModulesService } from '../modules/modules.service';
import { PermissionsService } from '../permissions/permissions.service';

/** 系统/生命周期列：不参与业务字段 diff (status 单独以 logStatus 记录) */
const SYSTEM_COLUMNS = ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at'];
const LOG_TABLE = 'data_change_log';

/**
 * 历史初始值批次标签。种子/历史数据在纳入审计前就已有值，但 data_change_log 只存变更后值，
 * 导致这些字段的**首次**变更回放不出原值 (被误判为「新增 null → 360」)。
 * logDiff 在首次变更该字段时，把变更前的真实值补记为一条「历史初始值」(独立批次，op_time 早 1ms)，
 * 展示层据此把运行值初始化为该值，后续变更即可正确显示「修改 350 → 360」。
 */
export const BASELINE_LABEL = '历史初始值';

export interface ChangeCtx {
  operatorCode?: string | null;   // 实际操作者 code (人员或角色)，解析为注册表 ID
  source: string;                 // realtime_save / save / submit / approval
  refId?: string | null;          // 同一次保存/审批相同 (审批日志 ID / business_no / 保存批次)
  label?: string | null;          // 来源展示名 (如 部门审核-通过)
}
interface LogEntry { tableName: string; recordId: any; fieldName: string; newValue: any; }

/**
 * 数据变更日志服务 (字段级完整审计，只存变更后值)。
 * - 每个变更字段一行 (主表/子表/中间表/status/删除)，new_value 为 JSON 原始值。
 * - 身份映射注册表 ID：operator_id=sys_user.id、role_id=role.id、mock_user_id 仅模拟他人时填。
 * - 提供字段级日志查询 + 基于 status 的汇总日志 (按 ref_id 批次聚合 + status 变迁史)。
 */
@Injectable()
export class DataChangeLogService {
  constructor(
    @Inject('BUSINESS_DB') private readonly businessDb: Knex,
    @Inject('CONFIG_DB') private readonly configDb: Knex,
    private readonly modulesService: ModulesService,
    private readonly permissionsService: PermissionsService,
  ) {}

  private async getMeta(moduleId: string) {
    const meta: any = await this.modulesService.getModuleMeta(moduleId);
    if (!meta || !meta.mainTable) throw new NotFoundException(`模块或主表不存在: ${moduleId}`);
    return meta;
  }

  private valuesEqual(a: any, b: any): boolean {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
    return String(a) === String(b);
  }

  /** 操作者 code → 注册表 ID (人员优先；仅角色时 operator_id 为空)。当前无真实模拟登录，mock_user_id 恒空。 */
  async resolveIdentity(code?: string | null): Promise<{ operator_id: any; mock_user_id: any; role_id: any }> {
    const out = { operator_id: null, mock_user_id: null, role_id: null };
    if (!code) return out;
    const user = await this.configDb('sys_user').where({ code }).first();
    if (user) {
      out.operator_id = user.id;
      const role = await this.configDb('role').where({ code: user.role_code }).first();
      out.role_id = role?.id ?? null;
      return out;
    }
    const role = await this.configDb('role').where({ code }).first();
    if (role) {
      out.role_id = role.id;
      // 角色码 → 该角色的代表人员 (sys_user.role_code)，使审计仍记录到具体操作人
      const rep = await this.configDb('sys_user').where({ role_code: code }).first();
      if (rep) out.operator_id = rep.id;
    }
    return out;
  }

  /** 批量写入字段级日志 (同一批次共享 op_time / 身份 / source / ref_id / label) */
  private async insertEntries(meta: any, rootId: any, entries: LogEntry[], ctx: ChangeCtx, opTimeOverride?: string) {
    if (!entries.length) return;
    const identity = await this.resolveIdentity(ctx.operatorCode);
    const opTime = opTimeOverride ?? new Date().toISOString(); // 毫秒精度
    const rows = entries.map(e => ({
      module_code: meta.id,
      root_table: meta.mainTable.tableName,
      root_id: rootId,
      table_name: e.tableName,
      record_id: e.recordId,
      field_name: e.fieldName,
      new_value: (e.newValue === null || e.newValue === undefined) ? null : JSON.stringify(e.newValue),
      operator_id: identity.operator_id,
      mock_user_id: identity.mock_user_id,
      role_id: identity.role_id,
      source: ctx.source,
      ref_id: ctx.refId ?? null,
      label: ctx.label ?? null,
      op_time: opTime,
    }));
    await this.businessDb(LOG_TABLE).insert(rows);
  }

  /**
   * 该单据已写入过审计的字段键集合。
   * 主表按「列」跨物理版本 (展示层运行值键为 main:列)，子表/中间表按「物理行 + 列」。
   */
  private async loggedFieldKeys(meta: any, rootId: any): Promise<Set<string>> {
    const t = meta.mainTable.tableName;
    const rows = await this.businessDb(LOG_TABLE)
      .where({ root_table: t, root_id: rootId })
      .select('table_name', 'record_id', 'field_name');
    const keys = new Set<string>();
    for (const r of rows) {
      keys.add(r.table_name === t ? `${r.table_name}||${r.field_name}` : `${r.table_name}|${r.record_id}|${r.field_name}`);
    }
    return keys;
  }

  /** 抓取某物理版本行的完整单据快照 (主表业务字段 + 子表行 + 中间表链接) */
  async snapshot(meta: any, physicalId: any): Promise<any> {
    const t = meta.mainTable.tableName;
    const main = (await this.businessDb(t).where('id', physicalId).first()) || {};
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    const subs: Record<string, any[]> = {};
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      subs[sub.tableName] = await this.businessDb(sub.tableName).where(sub.foreignKey, physicalId);
    }
    const junctions: Record<string, any[]> = {};
    for (const rel of meta.relations) {
      junctions[rel.junctionTable] = await this.businessDb(rel.junctionTable).where(rel.leftFk, physicalId);
    }
    return { main, subs, junctions };
  }

  /** 对比前后快照，字段级写入变更 (主表业务字段 + 子表内容 diff + 中间表链接 diff) */
  async logDiff(meta: any, rootId: any, before: any, after: any, afterPhysicalId: any, ctx: ChangeCtx) {
    const entries: LogEntry[] = [];
    const t = meta.mainTable.tableName;
    // 主表业务字段 (status 由 logStatus 单独记录)
    for (const f of meta.mainTable.fields) {
      const col = f.columnName;
      if (SYSTEM_COLUMNS.includes(col)) continue;
      const b = before?.main?.[col];
      const a = after?.main?.[col];
      if (!this.valuesEqual(b, a)) entries.push({ tableName: t, recordId: afterPhysicalId, fieldName: col, newValue: a ?? null });
    }
    // 子表内容 diff (按行 id 匹配)：同 id 行逐字段比对记「修改」(未变不记)；新 id 行逐字段记「新增」；移除的 id 行记 deleted。
    // 行身份稳定 (原地更新) 时，改价等只记该字段修改，不再整行删除+新增。
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      const bRows = before?.subs?.[sub.tableName] || [];
      const aRows = after?.subs?.[sub.tableName] || [];
      const bizCols = sub.fields
        .filter((f: any) => f.columnName !== 'id' && f.columnName !== sub.foreignKey && f.columnName !== 'created_at' && f.columnName !== 'updated_at')
        .map((f: any) => f.columnName);
      const bById = new Map<any, any>(bRows.map((r: any) => [r.id, r]));
      const aById = new Map<any, any>(aRows.map((r: any) => [r.id, r]));
      for (const r of aRows) {
        const b = bById.get(r.id);
        if (b) {
          // 同 id 行：仅记录发生变化的字段 (修改)
          for (const c of bizCols) if (!this.valuesEqual(b[c], r[c])) entries.push({ tableName: sub.tableName, recordId: r.id, fieldName: c, newValue: r[c] ?? null });
        } else {
          // 新 id 行：逐字段记录 (新增)
          for (const c of bizCols) entries.push({ tableName: sub.tableName, recordId: r.id, fieldName: c, newValue: r[c] ?? null });
        }
      }
      for (const r of bRows) if (!aById.has(r.id)) entries.push({ tableName: sub.tableName, recordId: r.id, fieldName: 'deleted', newValue: null });
    }
    // 中间表链接 diff (新增 tag 记 rightFk，移除记 deleted)
    // 移除链接时 new_value 保留「被移除的目标 id」(其它表删除仍记 null)：
    // 中间表物理行号对用户无意义，展示层据此把删除渲染成「标签 × 加急」而非「整行 null → 已删除」。
    for (const rel of meta.relations) {
      const bLinks = before?.junctions?.[rel.junctionTable] || [];
      const aLinks = after?.junctions?.[rel.junctionTable] || [];
      const bIds = new Set(bLinks.map((l: any) => l[rel.rightFk]));
      const aIds = new Set(aLinks.map((l: any) => l[rel.rightFk]));
      for (const l of aLinks) if (!bIds.has(l[rel.rightFk])) entries.push({ tableName: rel.junctionTable, recordId: l.id, fieldName: rel.rightFk, newValue: l[rel.rightFk] });
      for (const l of bLinks) if (!aIds.has(l[rel.rightFk])) entries.push({ tableName: rel.junctionTable, recordId: l.id, fieldName: 'deleted', newValue: l[rel.rightFk] ?? null });
    }

    // 历史/种子数据补基线：本次变更的字段若从未写入过审计，且变更前确有值，
    // 先补记一条「历史初始值」(独立批次，早 1ms)，使首次变更也能回放出原值 → 显示「修改」而非「新增」。
    const baselines: LogEntry[] = [];
    if (entries.length) {
      const logged = await this.loggedFieldKeys(meta, rootId);
      const seen = new Set<string>();
      for (const e of entries) {
        if (e.fieldName === 'deleted') continue;
        const key = e.tableName === t ? `${e.tableName}||${e.fieldName}` : `${e.tableName}|${e.recordId}|${e.fieldName}`;
        if (logged.has(key) || seen.has(key)) continue;
        let oldValue: any;
        if (e.tableName === t) {
          oldValue = before?.main?.[e.fieldName];
        } else {
          const sub = meta.subTables.find((s: any) => s.tableName === e.tableName);
          if (!sub) continue; // 中间表链接：新增链接即真新增，无历史值
          const row = (before?.subs?.[e.tableName] || []).find((r: any) => r.id === e.recordId);
          oldValue = row?.[e.fieldName];
        }
        if (oldValue === null || oldValue === undefined) continue; // 变更前本就无值 → 真新增
        seen.add(key);
        baselines.push({ tableName: e.tableName, recordId: e.recordId, fieldName: e.fieldName, newValue: oldValue });
      }
    }

    const now = Date.now();
    if (baselines.length) {
      await this.insertEntries(meta, rootId, baselines, {
        ...ctx,
        refId: ctx.refId ? `${ctx.refId}-BASE` : `BASE-${now}`,
        label: BASELINE_LABEL,
      }, new Date(now - 1).toISOString());
    }
    await this.insertEntries(meta, rootId, entries, ctx, new Date(now).toISOString());
  }

  /** 记录生命周期 status 变迁 (field_name=status) */
  async logStatus(meta: any, rootId: any, physicalId: any, newStatus: number, ctx: ChangeCtx) {
    await this.insertEntries(meta, rootId, [
      { tableName: meta.mainTable.tableName, recordId: physicalId, fieldName: 'status', newValue: newStatus },
    ], ctx);
  }

  /** 记录单据删除 (每个物理版本行一条 deleted) */
  async logDelete(meta: any, rootId: any, physicalIds: any[], ctx: ChangeCtx) {
    const entries = physicalIds.map(pid => ({ tableName: meta.mainTable.tableName, recordId: pid, fieldName: 'deleted', newValue: null }));
    await this.insertEntries(meta, rootId, entries, ctx);
  }

  /** 解析 new_value + 按角色脱敏 + 操作人/角色名解析 */
  private async decorate(rows: any[], roleCode: string, meta?: any) {
    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);
    // 中间表删除行的 new_value 是「被移除的目标 id」(即外键列值)，脱敏按该外键列判权，
    // 与新增链接一致；其它表的 deleted 行不含字段值，仍恒可读。
    const junctionFk = new Map<string, string>((meta?.relations || []).map((r: any) => [r.junctionTable, r.rightFk]));
    const opIds = [...new Set(rows.map(r => r.operator_id).filter(v => v != null))];
    const roleIds = [...new Set(rows.map(r => r.role_id).filter(v => v != null))];
    const users = opIds.length ? await this.configDb('sys_user').whereIn('id', opIds) : [];
    const roles = roleIds.length ? await this.configDb('role').whereIn('id', roleIds) : [];
    const userMap = new Map(users.map((u: any) => [u.id, u.name]));
    const roleMap = new Map(roles.map((r: any) => [r.id, r.name]));
    return rows.map(r => {
      const fk = junctionFk.get(r.table_name);
      const permColumn = (r.field_name === 'deleted' && fk) ? fk : r.field_name;
      const readable = (r.field_name === 'deleted' && !fk) || this.permissionsService.hasReadPermission(roleCode, r.table_name, permColumn, permMap);
      let val: any = null;
      if (r.new_value != null) { try { val = JSON.parse(r.new_value); } catch { val = r.new_value; } }
      return {
        id: r.id, moduleCode: r.module_code, rootTable: r.root_table, rootId: r.root_id,
        tableName: r.table_name, recordId: r.record_id, fieldName: r.field_name,
        newValue: readable ? val : '***', masked: !readable,
        operatorId: r.operator_id, mockUserId: r.mock_user_id, roleId: r.role_id,
        operator: userMap.get(r.operator_id) ?? roleMap.get(r.role_id) ?? null,
        source: r.source, refId: r.ref_id, label: r.label, opTime: r.op_time,
      };
    });
  }

  /** 字段级完整审计日志 (按变更时间升序、同批次内按 id；按角色脱敏)
   *  注：历史初始值可能在之后补记 (op_time 早于变更)，故回放必须按 op_time 而非 id 排序。 */
  async getChangeLog(moduleId: string, recordId: any, roleCode: string) {
    const meta = await this.getMeta(moduleId);
    const rows = await this.businessDb(LOG_TABLE)
      .where({ root_table: meta.mainTable.tableName, root_id: recordId }).orderBy('op_time', 'asc').orderBy('id', 'asc');
    return this.decorate(rows, roleCode || 'viewer', meta);
  }

  /** 某物理版本行的主表变更记录 (供版本详情) */
  async getRecordChanges(moduleId: string, recordId: any, roleCode: string, physicalId: any) {
    const meta = await this.getMeta(moduleId);
    const rows = await this.businessDb(LOG_TABLE)
      .where({ root_table: meta.mainTable.tableName, root_id: recordId, table_name: meta.mainTable.tableName, record_id: physicalId })
      .orderBy('op_time', 'asc').orderBy('id', 'asc');
    return this.decorate(rows, roleCode || 'viewer', meta);
  }

  /** 基于 status 的汇总日志：status 变迁史 + 按 ref_id 批次聚合 (每批含 status 与字段变更) */
  async getStatusSummary(moduleId: string, recordId: any, roleCode: string) {
    const meta = await this.getMeta(moduleId);
    const rows = await this.businessDb(LOG_TABLE)
      .where({ root_table: meta.mainTable.tableName, root_id: recordId }).orderBy('op_time', 'asc').orderBy('id', 'asc');
    const decorated = await this.decorate(rows, roleCode || 'viewer', meta);
    const batches = new Map<string, any>();
    for (const e of decorated) {
      const key = e.refId ?? `single-${e.id}`;
      if (!batches.has(key)) {
        batches.set(key, { refId: e.refId, source: e.source, label: e.label, operator: e.operator, opTime: e.opTime, status: null, changes: [] });
      }
      const b = batches.get(key);
      if (e.fieldName === 'status') b.status = e.newValue;
      else b.changes.push(e);
    }
    const statusHistory = decorated
      .filter(e => e.fieldName === 'status')
      .map(e => ({ status: e.newValue, label: e.label, source: e.source, operator: e.operator, opTime: e.opTime, refId: e.refId }));
    return {
      recordId, rootTable: meta.mainTable.tableName,
      statusHistory,
      batches: [...batches.values()],
    };
  }
}

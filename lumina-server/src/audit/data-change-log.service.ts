import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { Knex } from 'knex';
import { ModulesService } from '../modules/modules.service';
import { PermissionsService } from '../permissions/permissions.service';

/** 系统/生命周期列：不参与业务字段 diff (status 单独以 logStatus 记录) */
const SYSTEM_COLUMNS = ['id', 'logical_id', 'version', 'status', 'created_at', 'updated_at'];
const LOG_TABLE = 'data_change_log';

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
  private async insertEntries(meta: any, rootId: any, entries: LogEntry[], ctx: ChangeCtx, db: Knex | Knex.Transaction = this.businessDb, identityOverride?: any) {
    if (!entries.length) return;
    const identity = identityOverride ?? await this.resolveIdentity(ctx.operatorCode);
    const opTime = new Date().toISOString(); // 毫秒精度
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
    await db(LOG_TABLE).insert(rows);
  }

  /** 抓取某物理版本行的完整单据快照 (主表业务字段 + 子表行 + 中间表链接) */
  async snapshot(meta: any, physicalId: any, db: Knex | Knex.Transaction = this.businessDb): Promise<any> {
    const t = meta.mainTable.tableName;
    const main = (await db(t).where('id', physicalId).first()) || {};
    const junctionTables = new Set(meta.relations.map((r: any) => r.junctionTable));
    const subs: Record<string, any[]> = {};
    for (const sub of meta.subTables) {
      if (junctionTables.has(sub.tableName)) continue;
      subs[sub.tableName] = await db(sub.tableName).where(sub.foreignKey, physicalId);
    }
    const junctions: Record<string, any[]> = {};
    for (const rel of meta.relations) {
      junctions[rel.junctionTable] = await db(rel.junctionTable).where(rel.leftFk, physicalId);
    }
    return { main, subs, junctions };
  }

  /** 对比前后快照，字段级写入变更 (主表业务字段 + 子表内容 diff + 中间表链接 diff) */
  async logDiff(meta: any, rootId: any, before: any, after: any, afterPhysicalId: any, ctx: ChangeCtx, db: Knex | Knex.Transaction = this.businessDb, identity?: any) {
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
        .filter((f: any) => f.columnName !== 'id' && f.columnName !== 'logical_id' && f.columnName !== sub.foreignKey && f.columnName !== 'created_at' && f.columnName !== 'updated_at')
        .map((f: any) => f.columnName);
      // 历史缺失逻辑身份时仅回退同一物理 ID，不按内容或顺序推断血缘。
      const identity = (r: any) => String(r.logical_id ?? r.id);
      const bById = new Map<any, any>(bRows.map((r: any) => [identity(r), r]));
      const aById = new Map<any, any>(aRows.map((r: any) => [identity(r), r]));
      for (const r of aRows) {
        const b = bById.get(identity(r));
        if (b) {
          // 同 id 行：仅记录发生变化的字段 (修改)
          for (const c of bizCols) if (!this.valuesEqual(b[c], r[c])) entries.push({ tableName: sub.tableName, recordId: r.id, fieldName: c, newValue: r[c] ?? null });
        } else {
          // 新 id 行：逐字段记录 (新增)
          for (const c of bizCols) entries.push({ tableName: sub.tableName, recordId: r.id, fieldName: c, newValue: r[c] ?? null });
        }
      }
      for (const r of bRows) if (!aById.has(identity(r))) entries.push({ tableName: sub.tableName, recordId: r.id, fieldName: 'deleted', newValue: null });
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
    await this.insertEntries(meta, afterPhysicalId, entries, ctx, db, identity);
  }

  /** 记录生命周期 status 变迁 (field_name=status) */
  async logStatus(meta: any, rootId: any, physicalId: any, newStatus: number, ctx: ChangeCtx, db: Knex | Knex.Transaction = this.businessDb, identity?: any) {
    await this.insertEntries(meta, physicalId, [
      { tableName: meta.mainTable.tableName, recordId: physicalId, fieldName: 'status', newValue: newStatus },
    ], ctx, db, identity);
  }

  /** 记录单据删除 (每个物理版本行一条 deleted) */
  async logDelete(meta: any, rootId: any, physicalIds: any[], ctx: ChangeCtx, db: Knex | Knex.Transaction = this.businessDb, identity?: any) {
    for (const pid of physicalIds) {
      await this.insertEntries(meta, pid, [{ tableName: meta.mainTable.tableName, recordId: pid, fieldName: 'deleted', newValue: null }], ctx, db, identity);
    }
  }

  /**
   * 为主表/子表物理行解析可读的业务标识摘要 (供日志展示「哪个单据/哪条明细」的字段发生了变更)：
   *   - 主表行：业务单号字段 (如 *_no/*_code/*_number 或首个必填 STRING 字段) + 版本号 vN (版本化时)，如 `20240102003 · v1`
   *   - 子表行：首个可读 STRING 业务字段 (如 product_name → `鼠标垫`)，被物理删除的子表行从历史日志回退提取
   * 均受当前角色 READ 列级权限约束；不可读或无文本字段时返回 null (前端回退 `#recordId`)。
   */
  private pickSummaryField(tableMeta: any, excludeCols: Set<string>): any {
    const fields = (tableMeta?.fields || []).filter((f: any) => !excludeCols.has(f.columnName));
    return (
      fields.find((f: any) => /(_no|_code|_number|^no$|^code$|^number$)/i.test(f.columnName)) ||
      fields.find((f: any) => f.dataType === 'STRING' && f.required) ||
      fields.find((f: any) => f.dataType === 'STRING' || /name|title/i.test(f.columnName)) ||
      null
    );
  }

  private async buildRecordLabels(rows: any[], roleCode: string, meta?: any, permMap?: Map<string, number>) {
    const out = new Map<string, { recordLabel: string | null; docNo: string | null; versionNo: number | null }>();
    if (!meta?.mainTable || !rows.length) return out;
    const pMap = permMap || await this.permissionsService.getFieldPermissionsForRole(roleCode);
    const mainTable = meta.mainTable.tableName;
    const versioned = typeof meta.mainTable.isVersioned === 'boolean' ? meta.mainTable.isVersioned : (meta.mainTable.fields || []).some((f: any) => f.columnName === 'version');
    const mainNoField = this.pickSummaryField(meta.mainTable, new Set(SYSTEM_COLUMNS));
    const canReadMainNo = mainNoField
      ? this.permissionsService.hasReadPermission(roleCode, mainTable, mainNoField.columnName, pMap)
      : false;

    // 1. 主表物理行摘要 (订单号 + 版本号)
    const mainIds = [...new Set(rows.filter(r => r.table_name === mainTable).map(r => r.record_id).filter(v => v != null))];
    // 同时查询 root_id 关联的全部主表版本行，以便子表/中间表也能拿到所属单据号与版本
    const rootIds = [...new Set(rows.map(r => r.root_id).filter(v => v != null))];
    let mainRows: any[] = [];
    if (mainIds.length || rootIds.length) {
      mainRows = await this.businessDb(mainTable).whereIn('id', [...new Set([...mainIds, ...rootIds])]);
    }
    const mainById = new Map<any, any>(mainRows.map((m: any) => [m.id, m]));
    // 被整单物理删除时业务表已无行：从日志自身回退提取单号
    const loggedMainNo = new Map<any, any>();
    if (mainNoField && canReadMainNo) {
      for (const r of rows) {
        if (r.table_name === mainTable && r.field_name === mainNoField.columnName && r.new_value != null) {
          try { loggedMainNo.set(r.record_id, JSON.parse(r.new_value)); } catch { loggedMainNo.set(r.record_id, r.new_value); }
        }
      }
    }
    const allMainPids = new Set<any>([...mainIds, ...mainRows.map((m: any) => m.id)]);
    for (const pid of allMainPids) {
      const m = mainById.get(pid);
      const rawNo = canReadMainNo && mainNoField ? (m?.[mainNoField.columnName] ?? loggedMainNo.get(pid) ?? null) : null;
      const docNo = rawNo !== null && rawNo !== undefined && rawNo !== '' ? String(rawNo) : null;
      const versionNo = versioned && m?.version != null ? Number(m.version) : null;
      const parts = [docNo, versionNo != null ? `v${versionNo}` : null].filter(Boolean);
      out.set(`${mainTable}:${pid}`, {
        recordLabel: parts.length ? parts.join(' · ') : null,
        docNo,
        versionNo,
      });
    }

    // 2. 子表物理行摘要 (如商品名称 `鼠标垫`，及其所属父单据号)
    const junctionTables = new Set((meta.relations || []).map((r: any) => r.junctionTable));
    for (const sub of meta.subTables || []) {
      if (junctionTables.has(sub.tableName)) continue;
      const subIds = [...new Set(rows.filter(r => r.table_name === sub.tableName).map(r => r.record_id).filter(v => v != null))];
      if (!subIds.length) continue;
      const sumField = this.pickSummaryField(sub, new Set(['id', sub.foreignKey, 'created_at', 'updated_at']));
      const canReadSub = sumField
        ? this.permissionsService.hasReadPermission(roleCode, sub.tableName, sumField.columnName, pMap)
        : false;
      const subRows = await this.businessDb(sub.tableName).whereIn('id', subIds);
      const subById = new Map<any, any>(subRows.map((sr: any) => [sr.id, sr]));
      const loggedSubTitle = new Map<any, any>();
      if (sumField && canReadSub) {
        for (const r of rows) {
          if (r.table_name === sub.tableName && r.field_name === sumField.columnName && r.new_value != null) {
            try { loggedSubTitle.set(r.record_id, JSON.parse(r.new_value)); } catch { loggedSubTitle.set(r.record_id, r.new_value); }
          }
        }
      }
      for (const sid of subIds) {
        const sr = subById.get(sid);
        const rawTitle = canReadSub && sumField ? (sr?.[sumField.columnName] ?? loggedSubTitle.get(sid) ?? null) : null;
        const recordLabel = rawTitle !== null && rawTitle !== undefined && rawTitle !== '' ? String(rawTitle) : null;
        const parentMain = sr?.[sub.foreignKey] != null ? out.get(`${mainTable}:${sr[sub.foreignKey]}`) : null;
        out.set(`${sub.tableName}:${sid}`, {
          recordLabel,
          docNo: parentMain?.docNo ?? null,
          versionNo: parentMain?.versionNo ?? null,
        });
      }
    }
    return out;
  }

  /** 解析 new_value + 按角色脱敏 + 操作人/角色名解析 + 所属单据/行标识解析 */
  private async decorate(rows: any[], roleCode: string, meta?: any) {
    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode);
    // 中间表删除行的 new_value 是「被移除的目标 id」(即外键列值)，脱敏按该外键列判权，
    // 与新增链接一致；其它表的 deleted 行不含字段值，仍恒可读。
    const junctionFk = new Map<string, string>((meta?.relations || []).map((r: any) => [r.junctionTable, r.rightFk]));
    const recLabels = await this.buildRecordLabels(rows, roleCode, meta, permMap);
    // 只在各版本单号一致时回退；未知所属物理版本的关联/已删行不猜版本号。
    const mainLabels = [...recLabels.entries()]
      .filter(([k]) => k.startsWith(`${meta?.mainTable?.tableName}:`))
      .map(([, v]) => v.docNo).filter((v): v is string => !!v);
    const uniqueDocNos = [...new Set(mainLabels)];
    const fallbackDocNo = uniqueDocNos.length === 1 ? uniqueDocNos[0] : null;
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
      const lbl = recLabels.get(`${r.table_name}:${r.record_id}`);
      return {
        id: r.id, moduleCode: r.module_code, rootTable: r.root_table, rootId: r.root_id,
        tableName: r.table_name, recordId: r.record_id, fieldName: r.field_name,
        recordLabel: lbl?.recordLabel ?? null,
        docNo: lbl?.docNo ?? fallbackDocNo,
        versionNo: lbl?.versionNo ?? null,
        newValue: readable ? val : '***', masked: !readable,
        operatorId: r.operator_id, mockUserId: r.mock_user_id, roleId: r.role_id,
        operator: userMap.get(r.operator_id) ?? roleMap.get(r.role_id) ?? null,
        source: r.source, refId: r.ref_id, label: r.label, opTime: r.op_time,
      };
    });
  }

  /** API 接收单据逻辑 ID + 可选版本，日志始终按物理主表行隔离。 */
  private async resolveRootVersion(meta: any, recordId: any, version?: number | null): Promise<any> {
    const versioned = typeof meta.mainTable.isVersioned === 'boolean' ? meta.mainTable.isVersioned :
      (meta.mainTable.fields || []).some((f: any) => f.columnName === 'version');
    if (!versioned) return { id: recordId, version: null };
    let q = this.businessDb(meta.mainTable.tableName).where('logical_id', recordId);
    if (version !== undefined && version !== null) q = q.where('version', version);
    else q = q.where('status', '<>', -99).orderBy('version', 'desc');
    const row = await q.select('id', 'version').first();
    if (row) return row;
    let deleted = this.businessDb('document_deleted_version').where({ root_table: meta.mainTable.tableName, logical_id: recordId });
    if (version !== undefined && version !== null) deleted = deleted.where('version', version);
    else deleted = deleted.where('status', '<>', -99).orderBy('version', 'desc');
    const tombstone = await deleted.first();
    if (!tombstone) throw new NotFoundException(version != null ? `版本不存在: v${version}` : '单据不存在');
    return { id: tombstone.root_id, version: tombstone.version };
  }

  private async resolvePhysicalRoot(meta: any, recordId: any, version?: number | null): Promise<any> {
    return (await this.resolveRootVersion(meta, recordId, version)).id;
  }

  private rootQuery(meta: any, physicalId: any) {
    return this.businessDb(LOG_TABLE)
      .where({ root_table: meta.mainTable.tableName, root_id: physicalId })
      .whereNotExists(this.businessDb('audit_root_unresolved').select(this.businessDb.raw('1'))
        .whereRaw('audit_root_unresolved.log_id = data_change_log.id'));
  }

  /** 旧日志归属不明时只报告数量，不能将其猜分到某个版本。 */
  async getUnresolvedCount(moduleId: string, logicalId: any) {
    const meta = await this.getMeta(moduleId);
    const row = await this.businessDb('audit_root_unresolved as u')
      .join('data_change_log as l', 'u.log_id', 'l.id')
      .where({ 'l.root_table': meta.mainTable.tableName, 'l.root_id': logicalId }).count({ total: '*' }).first();
    return { count: Number(row?.total ?? 0) };
  }

  /** 每版本的前值基线，不作为日志事件；所有字段按当前角色逐列脱敏。 */
  async getVersionBaseline(moduleId: string, recordId: any, roleCode: string, version?: number | null) {
    const meta = await this.getMeta(moduleId);
    const resolved = await this.resolveRootVersion(meta, recordId, version);
    const physicalId = resolved.id;
    const entry = await this.businessDb('document_version_baseline').where({ root_table: meta.mainTable.tableName, root_id: physicalId }).first();
    if (!entry) return { entries: [], complete: !(Number(resolved.version) > 1) };
    const snapshot = JSON.parse(entry.snapshot);
    const permMap = await this.permissionsService.getFieldPermissionsForRole(roleCode || 'viewer');
    const result: any[] = [];
    let complete = true;
    const hasField = (row: any, field: string) => Object.prototype.hasOwnProperty.call(row || {}, field);
    const add = (table: string, rowId: any, field: string, value: any) => {
      const readable = this.permissionsService.hasReadPermission(roleCode || 'viewer', table, field, permMap);
      result.push({ tableName: table, recordId: rowId, fieldName: field, newValue: readable ? (value ?? null) : '***', masked: !readable });
    };
    for (const f of meta.mainTable.fields) if (!SYSTEM_COLUMNS.includes(f.columnName) || f.columnName === 'status') {
      if (hasField(snapshot.main, f.columnName)) add(meta.mainTable.tableName, physicalId, f.columnName, snapshot.main[f.columnName]);
      else complete = false;
    }
    const junctions = new Set(meta.relations.map((r: any) => r.junctionTable));
    for (const sub of meta.subTables) {
      if (junctions.has(sub.tableName)) continue;
      if (!hasField(snapshot.subs, sub.tableName)) complete = false;
      for (const row of snapshot.subs?.[sub.tableName] || []) {
        for (const f of sub.fields) if (!SYSTEM_COLUMNS.includes(f.columnName) && f.columnName !== sub.foreignKey) {
          if (hasField(row, f.columnName)) add(sub.tableName, row.id, f.columnName, row[f.columnName]);
          else complete = false;
        }
      }
    }
    for (const rel of meta.relations) {
      if (!hasField(snapshot.junctions, rel.junctionTable)) complete = false;
      for (const row of snapshot.junctions?.[rel.junctionTable] || []) {
        if (hasField(row, rel.rightFk)) add(rel.junctionTable, row.id, rel.rightFk, row[rel.rightFk]);
        else complete = false;
      }
    }
    return { entries: result, complete };
  }

  /** 字段级完整审计日志 (按变更时间升序、同批次内按 id；按角色脱敏) */
  async getChangeLog(moduleId: string, recordId: any, roleCode: string, version?: number | null) {
    const meta = await this.getMeta(moduleId);
    const physicalId = await this.resolvePhysicalRoot(meta, recordId, version);
    const rows = await this.rootQuery(meta, physicalId).orderBy('op_time', 'asc').orderBy('id', 'asc');
    return this.decorate(rows, roleCode || 'viewer', meta);
  }

  /** 某物理版本行的主表变更记录 (供版本详情) */
  async getRecordChanges(moduleId: string, recordId: any, roleCode: string, physicalId: any) {
    const meta = await this.getMeta(moduleId);
    const rows = await this.rootQuery(meta, physicalId)
      .where({ table_name: meta.mainTable.tableName, record_id: physicalId })
      .orderBy('op_time', 'asc').orderBy('id', 'asc');
    return this.decorate(rows, roleCode || 'viewer', meta);
  }

  /** 基于 status 的汇总日志：status 变迁史 + 按 ref_id 批次聚合 (每批含 status 与字段变更) */
  async getStatusSummary(moduleId: string, recordId: any, roleCode: string, version?: number | null) {
    const meta = await this.getMeta(moduleId);
    const physicalId = await this.resolvePhysicalRoot(meta, recordId, version);
    const rows = await this.rootQuery(meta, physicalId).orderBy('op_time', 'asc').orderBy('id', 'asc');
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

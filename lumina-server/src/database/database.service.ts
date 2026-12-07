import { Injectable, Inject } from '@nestjs/common';
import { Knex } from 'knex';
import * as fs from 'fs';
import * as path from 'path';

/**
 * 数据库服务
 * 
 * 管理两个独立的数据库：
 * 1. configDb (配置数据库): 存储模块配置、字段映射、权限配置等系统配置数据
 * 2. businessDb (业务数据库): 存储业务数据
 * 
 * 初始化方式：直接读取 sql/ 下的 init_config.sql / init_business.sql 并执行。
 */
@Injectable()
export class DatabaseService {
  constructor(
    @Inject('CONFIG_DB') private readonly configDb: Knex,
    @Inject('BUSINESS_DB') private readonly businessDb: Knex,
  ) {
    console.log('[数据库服务] 服务已创建');
    console.log('[数据库服务] - configDb: 配置数据库 (模块、字段、权限)');
    console.log('[数据库服务] - businessDb: 业务数据库 (业务数据)');
  }

  /**
   * 删除数据库文件（仅适用于 SQLite）
   */
  async deleteDatabaseFiles() {
    console.log('[数据库服务] 检查并删除现有数据库文件...');
    
    const dataDir = path.join(process.cwd(), 'data');
    const dbFiles = ['business.db', 'config.db'];
    
    let deletedCount = 0;
    
    for (const dbFile of dbFiles) {
      const filePath = path.join(dataDir, dbFile);
      
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
          console.log(`[数据库服务] ✓ 已删除: ${dbFile}`);
          deletedCount++;
        } catch (error) {
          console.error(`[数据库服务] ✗ 删除失败: ${dbFile}`, error);
        }
      } else {
        console.log(`[数据库服务] - 文件不存在: ${dbFile}`);
      }
    }
    
    if (deletedCount > 0) {
      console.log(`[数据库服务] 共删除 ${deletedCount} 个数据库文件`);
    } else {
      console.log(`[数据库服务] 没有需要删除的数据库文件`);
    }
  }

  /**
   * 数据库初始化主流程
   */
  async initializeDatabase() {
    console.log('[数据库服务] ========== 开始初始化数据库 ==========');
    const businessSqlPath = path.join(process.cwd(), 'sql', 'init_business.sql');
    const configSqlPath = path.join(process.cwd(), 'sql', 'init_config.sql');

    try {
      const businessInitialized = await this.checkIfInitialized(this.businessDb, 'orders');
      // 旧库必须先离线只读评估并备份，禁止服务启动时静默改写审计数据。
      if (businessInitialized && await this.businessDb.schema.hasTable('data_change_log')) {
        const hasLogs = !!(await this.businessDb('data_change_log').select('id').first());
        const hasMarker = await this.businessDb.schema.hasTable('lumina_migrations') &&
          !!(await this.businessDb('lumina_migrations').where('name', 'audit_physical_root_v1').first());
        if (hasLogs && !hasMarker && process.env.LUMINA_ALLOW_AUDIT_ROOT_MIGRATION !== '1') {
          throw new Error('旧审计日志待评估：先运行 npm run audit:assess（只读）并备份，再显式设置 LUMINA_ALLOW_AUDIT_ROOT_MIGRATION=1 执行迁移');
        }
      }
      if (!businessInitialized) {
        console.log('[数据库服务] 正在执行 init_business.sql...');
        const businessSql = fs.readFileSync(businessSqlPath, 'utf8');
        await this.executeRawSql(this.businessDb, businessSql);
        console.log('[数据库服务] ✓ 业务数据库初始化完成');
      } else {
        console.log('[数据库服务] ✓ 业务数据库已存在表，跳过初始化');
      }

      const configInitialized = await this.checkIfInitialized(this.configDb, 'module_meta');
      if (!configInitialized) {
        console.log('[数据库服务] 正在执行 init_config.sql...');
        const configSql = fs.readFileSync(configSqlPath, 'utf8');
        await this.executeRawSql(this.configDb, configSql);
        console.log('[数据库服务] ✓ 配置数据库初始化完成');
      } else {
        console.log('[数据库服务] ✓ 配置数据库已存在表，跳过初始化');
      }

      await this.ensureOrderModuleAndWorkflow();
      await this.ensureFieldRequiredColumn();
      await this.ensureWorkflowRoles();
      await this.ensureApproverEditPermission();
      await this.ensureWorkflowApprovalConfig();
      await this.ensureUserRegistry();
      await this.ensureApprovalBaseline();
      await this.ensureChangeVersionTables();
      await this.ensureOrderVersioning();
      await this.ensureVersionCapabilities();
      await this.ensureBusinessLogicalIds();
      await this.ensurePhysicalAuditRoots();
      await this.businessDb.raw(`CREATE TABLE IF NOT EXISTS document_version_baseline (root_table TEXT NOT NULL, root_id INTEGER NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(root_table, root_id))`);
      await this.businessDb.raw(`CREATE TABLE IF NOT EXISTS document_deleted_version (root_table TEXT NOT NULL, logical_id INTEGER NOT NULL, version INTEGER NOT NULL, root_id INTEGER NOT NULL, status INTEGER NOT NULL, PRIMARY KEY(root_table, logical_id, version), UNIQUE(root_table, root_id))`);
      await this.businessDb.raw(`CREATE TABLE IF NOT EXISTS document_creator (root_table TEXT NOT NULL, logical_id INTEGER NOT NULL, creator_user_id INTEGER, creator_source TEXT NOT NULL DEFAULT 'actual', PRIMARY KEY(root_table, logical_id))`);
      if (!await this.businessDb.schema.hasColumn('document_creator', 'creator_source')) await this.businessDb.schema.alterTable('document_creator', t => t.string('creator_source').notNullable().defaultTo('actual'));
      await this.businessDb.raw(`CREATE TABLE IF NOT EXISTS workflow_sync_effect (job_id TEXT PRIMARY KEY, result TEXT NOT NULL)`);
      await this.configDb.raw(`CREATE TABLE IF NOT EXISTS workflow_chain_snapshot (business_no TEXT PRIMARY KEY, nodes TEXT NOT NULL)`);
      await this.configDb.raw(`CREATE TABLE IF NOT EXISTS workflow_chain_round (business_no TEXT NOT NULL, start_log_id INTEGER NOT NULL, nodes TEXT NOT NULL, PRIMARY KEY (business_no, start_log_id))`);
      await this.configDb.raw(`CREATE TABLE IF NOT EXISTS workflow_sync_job (id TEXT PRIMARY KEY, business_no TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
      await this.configDb.raw(`CREATE INDEX IF NOT EXISTS idx_workflow_sync_pending ON workflow_sync_job (business_no, state)`);
      if (!await this.configDb.schema.hasColumn('workflow_sync_job', 'payload')) await this.configDb.schema.alterTable('workflow_sync_job', t => t.text('payload'));

    } catch (error) {
      console.error('[数据库服务] 初始化过程中发生错误:', error);
      throw error;
    }

    console.log('[数据库服务] ========== 所有数据库初始化完成 ==========\n');
  }

  /** 旧 root_id 是逻辑 ID；仅在证据唯一时改写，无法定位的行隔离而不猜测。 */
  private async ensurePhysicalAuditRoots(): Promise<void> {
    const versioned = await this.configDb('table_meta')
      .join('datasource_meta', 'table_meta.datasource_id', 'datasource_meta.id')
      .where('table_meta.is_versioned', 1).where('datasource_meta.schema_name', 'business.db')
      .select('table_meta.table_name');
    const names = new Set(versioned.map((t: any) => t.table_name));
    await this.businessDb.transaction(async trx => {
      await trx.raw(`CREATE TABLE IF NOT EXISTS lumina_migrations (name TEXT PRIMARY KEY, completed_at TEXT NOT NULL)`);
      await trx.raw(`CREATE TABLE IF NOT EXISTS audit_root_unresolved (log_id INTEGER PRIMARY KEY, reason TEXT NOT NULL)`);
      if (await trx('lumina_migrations').where('name', 'audit_physical_root_v1').first()) return;
      const rows = await trx('data_change_log').orderBy('id');
      const grouped = new Map<string, any[]>();
      for (const row of rows) {
        if (!names.has(row.root_table)) continue;
        const batch = row.ref_id != null && row.ref_id !== '' ? `ref:${row.ref_id}:time:${row.op_time}` : `row:${row.id}`;
        const key = JSON.stringify([row.root_table, row.root_id, row.source, batch]);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key)!.push(row);
      }
      let unresolved = 0;
      for (const group of grouped.values()) {
        const first = group[0];
        const versions = await trx(first.root_table).where('logical_id', first.root_id).select('id');
        const valid = new Set(versions.map((r: any) => String(r.id)));
        const evidence = new Set(group.filter((r: any) => r.table_name === first.root_table && valid.has(String(r.record_id))).map((r: any) => String(r.record_id)));
        let physical: any = null;
        if (evidence.size === 1) physical = [...evidence][0];
        for (const row of group) {
          if (physical !== null) {
            if (String(row.root_id) !== String(physical)) await trx('data_change_log').where('id', row.id).update({ root_id: physical });
          } else {
            await trx('audit_root_unresolved').insert({ log_id: row.id, reason: '无法唯一确定物理版本' });
            unresolved++;
          }
        }
      }
      await trx('lumina_migrations').insert({ name: 'audit_physical_root_v1', completed_at: new Date().toISOString() });
      if (unresolved) console.warn(`[Audit] ${unresolved} 条旧日志版本不明，保留原记录并隔离，未猜测归属`);
    });
  }

  /** 版本化能力显式持久化；普通业务表即使有 version 字段也不会被新 logical_id 误识为版本表。 */
  private async ensureVersionCapabilities(): Promise<void> {
    if (await this.configDb.schema.hasColumn('table_meta', 'is_versioned')) return;
    await this.configDb.schema.alterTable('table_meta', t => t.integer('is_versioned').notNullable().defaultTo(0));
    const tables = await this.configDb('table_meta').select('id');
    for (const table of tables) {
      const fields = await this.configDb('field_meta').where('table_meta_id', table.id).whereIn('column_name', ['logical_id', 'version']).select('column_name');
      if (new Set(fields.map((f: any) => f.column_name)).size === 2) {
        await this.configDb('table_meta').where('id', table.id).update({ is_versioned: 1 });
      }
    }
  }

  /**
   * 为本业务库中已注册的业务表引入稳定逻辑身份。
   * 老行无法可靠推断跨版本血缘：仅按本行主键初始化，绝不按内容或顺序猜测。
   * 新行由触发器在同一事务内填充；版本复制可显式继承来源 logical_id。
   */
  async ensureBusinessLogicalIds(tableIds?: number[]): Promise<void> {
    let query = this.configDb('table_meta')
      .join('datasource_meta', 'table_meta.datasource_id', 'datasource_meta.id')
      .select('table_meta.id', 'table_meta.table_name', 'table_meta.primary_column', 'table_meta.is_versioned', 'datasource_meta.schema_name');
    if (tableIds) query = query.whereIn('table_meta.id', tableIds);
    else query = query.where('datasource_meta.schema_name', 'business.db');
    const tables = await query;
    if (tableIds && tables.length !== new Set(tableIds.map(Number)).size) throw new Error('表或数据源元数据不存在');
    const q = (identifier: string) => `"${String(identifier).replace(/"/g, '""')}"`;
    for (const meta of tables) {
      const table = String(meta.table_name);
      const pk = String(meta.primary_column || 'id');
      if (meta.schema_name !== 'business.db') throw new Error(`数据源 ${meta.schema_name} 尚不支持逻辑身份升级`);
      if (['data_change_log', 'document_creator', 'document_version_baseline', 'document_deleted_version', 'workflow_sync_effect'].includes(table)) {
        throw new Error('系统审计及版本身份表不能注册为业务表');
      }
      if (!await this.businessDb.schema.hasTable(table)) {
        if (tableIds) throw new Error(`业务表 ${table} 不存在`);
        continue;
      }
      if (pk !== 'id') throw new Error(`业务表 ${table} 当前仅支持 id 物理主键`);
      if (!await this.businessDb.schema.hasColumn(table, pk)) throw new Error(`业务表 ${table} 缺少主键列 ${pk}`);
      const columns: any[] = await this.businessDb.raw(`PRAGMA table_info(${q(table)})`);
      const primary = columns.find(c => c.name === pk);
      if (!primary?.pk) throw new Error(`业务表 ${table} 主键 ${pk} 不是物理主键`);
      const versioned = Number(meta.is_versioned) === 1;
      await this.businessDb.transaction(async trx => {
        if (!await trx.schema.hasColumn(table, 'logical_id')) {
          await trx.schema.alterTable(table, t => t.specificType('logical_id', primary.type || 'TEXT'));
        }
        if (versioned) {
          if (!columns.some(c => c.name === 'version') || !columns.some(c => c.name === 'status')) {
            throw new Error(`版本表 ${table} 缺少 version 或 status 列`);
          }
          if (await trx(table).whereNull('logical_id').orWhere('logical_id', 0).first()) {
            throw new Error(`版本表 ${table} 存在不确定的逻辑身份，不能自动猜测`);
          }
          await trx.raw(`CREATE UNIQUE INDEX IF NOT EXISTS ${q(`lumina_version_unique_${meta.id}`)} ON ${q(table)} (logical_id, version)`);
          await trx.raw(`CREATE UNIQUE INDEX IF NOT EXISTS ${q(`lumina_inflight_unique_${meta.id}`)} ON ${q(table)} (logical_id) WHERE status > 0 AND status < 99`);
          await trx.raw(`CREATE TRIGGER IF NOT EXISTS ${q(`lumina_logical_id_fill_versioned_${meta.id}`)} AFTER INSERT ON ${q(table)}
            WHEN NEW.logical_id IS NULL OR NEW.logical_id = 0 BEGIN
              UPDATE ${q(table)} SET logical_id = NEW.${q(pk)} WHERE ${q(pk)} = NEW.${q(pk)};
            END`);
          await trx.raw(`CREATE TRIGGER IF NOT EXISTS ${q(`lumina_logical_id_immutable_versioned_${meta.id}`)} BEFORE UPDATE OF logical_id ON ${q(table)}
            WHEN OLD.logical_id IS NOT NULL AND OLD.logical_id <> 0 AND NEW.logical_id IS NOT OLD.logical_id BEGIN
              SELECT RAISE(ABORT, 'logical_id is immutable');
            END`);
        } else {
          await trx(table).whereNull('logical_id').update({ logical_id: trx.ref(pk) });
          const trigger = q(`lumina_logical_id_${meta.id}`);
          await trx.raw(`CREATE TRIGGER IF NOT EXISTS ${trigger} AFTER INSERT ON ${q(table)}
            WHEN NEW.logical_id IS NULL BEGIN
              UPDATE ${q(table)} SET logical_id = NEW.${q(pk)} WHERE ${q(pk)} = NEW.${q(pk)};
            END`);
          const lockTrigger = q(`lumina_logical_id_immutable_${meta.id}`);
          await trx.raw(`CREATE TRIGGER IF NOT EXISTS ${lockTrigger} BEFORE UPDATE OF logical_id ON ${q(table)}
            WHEN OLD.logical_id IS NOT NULL AND NEW.logical_id IS NOT OLD.logical_id BEGIN
              SELECT RAISE(ABORT, 'logical_id is immutable');
            END`);
        }
      });
      let field = await this.configDb('field_meta').where({ table_meta_id: meta.id, column_name: 'logical_id' }).first();
      if (!field) {
        const [id] = await this.configDb('field_meta').insert({ table_meta_id: meta.id, column_name: 'logical_id', label: '逻辑ID', data_type: /INT/i.test(primary.type || '') ? 'NUMBER' : 'STRING', is_required: 0 });
        field = { id };
      }
      const roles = await this.configDb('role').select('code');
      for (const role of roles) {
        const exists = await this.configDb('field_permission').where({ field_meta_id: field.id, role_code: role.code }).first();
        if (!exists) await this.configDb('field_permission').insert({ field_meta_id: field.id, role_code: role.code, perm_value: 4 });
      }
    }
  }

  /**
   * 检查数据库是否已经初始化（判断核心表是否存在）
   */
  private async checkIfInitialized(db: Knex, tableName: string): Promise<boolean> {
    return await db.schema.hasTable(tableName);
  }

  /**
   * 执行多语句的原始 SQL 脚本
   */
  private async executeRawSql(db: Knex, sql: string) {
    const connection = await db.client.acquireConnection();
    try {
      // better-sqlite3 的 exec 为同步接口，使用同一连接执行完整脚本。
      connection.exec(sql);
    } finally {
      await db.client.releaseConnection(connection);
    }
  }

  /**
   * 兼容存量配置库：补充 field_meta.is_required 列，
   * 并依据业务库物理 schema (NOT NULL 且无默认值的业务列) 回填必填标记。
   * 幂等：列已存在时仅回填 is_required=0 且物理列必填的记录。
   */
  private async ensureFieldRequiredColumn(): Promise<void> {
    const hasColumn = await this.configDb.schema.hasColumn('field_meta', 'is_required');
    if (!hasColumn) {
      await this.configDb.schema.alterTable('field_meta', (table) => {
        table.integer('is_required').notNullable().defaultTo(0);
      });
      console.log('[数据库服务] ✓ field_meta 已补充 is_required 列');
    }

    const tables = await this.configDb('table_meta').select('id', 'table_name');
    for (const t of tables) {
      const exists = await this.businessDb.schema.hasTable(t.table_name);
      if (!exists) continue;

      const columns: Array<{ name: string; notnull: number; dflt_value: any; pk: number }> =
        await this.businessDb.raw(`PRAGMA table_info(${t.table_name})`);

      const requiredColumns = columns
        .filter(c =>
          c.pk === 0 &&
          c.notnull === 1 &&
          c.dflt_value === null &&
          c.name !== 'id' &&
          !c.name.endsWith('_id'),
        )
        .map(c => c.name);

      if (requiredColumns.length > 0) {
        await this.configDb('field_meta')
          .where('table_meta_id', t.id)
          .whereIn('column_name', requiredColumns)
          .update({ is_required: 1 });
      }
    }
  }

  /**
   * 兼容存量配置库：注册 Order 审批链使用的流程角色，
   * 并授予全字段只读 (4) 权限，保证审批人可查阅订单上下文。
   */
  private async ensureWorkflowRoles(): Promise<void> {
    const workflowRoles = [
      { code: 'order_operator', name: '订单经办人' },
      { code: 'order_manager', name: '订单主管' },
      { code: 'finance_reviewer', name: '财务审核员' },
    ];

    await this.configDb.transaction(async (trx) => {
      for (const role of workflowRoles) {
        const existing = await trx('role').where('code', role.code).first();
        if (!existing) {
          await trx('role').insert(role);
        }

        const granted = await trx('field_permission')
          .where('role_code', role.code)
          .select('field_meta_id');
        const grantedIds = new Set(granted.map((g: any) => g.field_meta_id));

        const allFields = await trx('field_meta').select('id');
        const missing = allFields
          .filter((f: any) => !grantedIds.has(f.id))
          .map((f: any) => ({ field_meta_id: f.id, role_code: role.code, perm_value: 4 }));

        if (missing.length > 0) {
          await trx('field_permission').insert(missing);
        }
      }
    });
  }

  /**
   * 审批中编辑：授予审批角色 (order_manager / finance_reviewer) 业务字段编辑权限 (读+改+增=7)，
   * 系统/生命周期列保持只读 (4)。幂等——仅提升不足 7 的业务字段，不降级、不动系统列。
   * 使「当前审批节点相关人员有编辑权限即可编辑表单」开箱可用 (仍受当前节点指派 + 在途门禁)。
   */
  private async ensureApproverEditPermission(): Promise<void> {
    const approverRoles = ['order_manager', 'finance_reviewer'];
    const systemCols = ['id', 'created_at', 'updated_at', 'logical_id', 'version', 'status'];
    await this.configDb.transaction(async (trx) => {
      const fields = await trx('field_meta').select('id', 'column_name');
      const businessIds = fields
        .filter((f: any) => !systemCols.includes(f.column_name))
        .map((f: any) => f.id);
      if (businessIds.length === 0) return;
      for (const role of approverRoles) {
        await trx('field_permission')
          .where('role_code', role)
          .whereIn('field_meta_id', businessIds)
          .where('perm_value', '<', 7)
          .update({ perm_value: 7 });
      }
    });
  }

  private async ensureOrderModuleAndWorkflow(): Promise<void> {
    await this.configDb.transaction(async (trx) => {
      const oldOrderModule = await trx('module_meta').where('id', 'order').first();
      const newOrderModule = await trx('module_meta').where('id', 'Order').first();

      if (oldOrderModule && !newOrderModule) {
        await trx('module_meta').insert({
          id: 'Order',
          name: oldOrderModule.name,
          description: oldOrderModule.description,
          created_at: oldOrderModule.created_at,
          updated_at: oldOrderModule.updated_at,
        });

        const oldBindings = await trx('module_table_meta')
          .where('module_id', 'order')
          .select('table_meta_id', 'sort_order');
        if (oldBindings.length > 0) {
          await trx('module_table_meta').insert(
            oldBindings.map((binding) => ({
              module_id: 'Order',
              table_meta_id: binding.table_meta_id,
              sort_order: binding.sort_order,
            })),
          );
        }
        await trx('module_table_meta').where('module_id', 'order').delete();
        await trx('module_meta').where('id', 'order').delete();
      }

      await trx('sys_approval_chain_config')
        .where('module_id', 'order')
        .update({ module_id: 'Order' });
      await trx('sys_approval_instance')
        .where('module_id', 'order')
        .update({ module_id: 'Order' });

      const currentOrderNodes = await trx('sys_approval_chain_config')
        .where('module_id', 'Order')
        .count<{ count: number }[]>({ count: '*' })
        .first();
      if (Number(currentOrderNodes?.count ?? 0) > 0) return;

      const legacyInstances = await trx('sys_approval_instance')
        .where('module_id', 'MOD-SCORE-DETAIL')
        .count<{ count: number }[]>({ count: '*' })
        .first();
      if (Number(legacyInstances?.count ?? 0) === 0) {
        await trx('sys_approval_chain_config')
          .where('module_id', 'MOD-SCORE-DETAIL')
          .delete();
      }

      const [managerNodeId] = await trx('sys_approval_chain_config').insert({
        module_id: 'Order',
        up_id: 0,
        next_id: 0,
        node_name: '订单主管审批',
        node_type: 'user_task',
        role_target: 'order_manager',
        approver_type: 'role',
        approvers: JSON.stringify({ roles: ['order_manager'], users: [] }),
        approve_mode: 'OR',
        re_approval_strategy: 'strict_reset',
      });
      const [financeNodeId] = await trx('sys_approval_chain_config').insert({
        module_id: 'Order',
        up_id: managerNodeId,
        next_id: 0,
        node_name: '财务审核',
        node_type: 'user_task',
        role_target: 'finance_reviewer',
        approver_type: 'role',
        approvers: JSON.stringify({ roles: ['finance_reviewer'], users: [] }),
        approve_mode: 'OR',
        re_approval_strategy: 'strict_reset',
      });
      await trx('sys_approval_chain_config')
        .where('id', managerNodeId)
        .update({ next_id: financeNodeId });
    });
  }

  /**
   * 兼容存量配置库：为审批链配置补充审批人/审批模式列，为任务表补充指派对象列，
   * 并按既有 role_target 回填审批人配置 (单角色或签)。幂等。
   */
  private async ensureWorkflowApprovalConfig(): Promise<void> {
    const chainHasApproverType = await this.configDb.schema.hasColumn('sys_approval_chain_config', 'approver_type');
    if (!chainHasApproverType) {
      await this.configDb.schema.alterTable('sys_approval_chain_config', (table) => {
        table.string('approver_type', 20).defaultTo('role');
        table.text('approvers').nullable();
        table.string('approve_mode', 10).defaultTo('OR');
      });
      console.log('[数据库服务] ✓ sys_approval_chain_config 已补充 approver_type/approvers/approve_mode 列');
    }

    const taskHasAssignee = await this.configDb.schema.hasColumn('sys_approval_task', 'assignee');
    if (!taskHasAssignee) {
      await this.configDb.schema.alterTable('sys_approval_task', (table) => {
        table.string('assignee', 100).nullable();
        table.string('assignee_type', 20).nullable();
      });
      console.log('[数据库服务] ✓ sys_approval_task 已补充 assignee/assignee_type 列');
    }

    // 回填：既有单角色节点 → 审批人配置 (role_target → roles[0])，默认或签
    const legacyNodes = await this.configDb('sys_approval_chain_config')
      .whereNull('approvers')
      .whereNotNull('role_target');
    for (const node of legacyNodes) {
      await this.configDb('sys_approval_chain_config')
        .where('id', node.id)
        .update({
          approver_type: node.approver_type || 'role',
          approvers: JSON.stringify({ roles: [node.role_target], users: [] }),
          approve_mode: node.approve_mode || 'OR',
        });
    }
    if (legacyNodes.length > 0) {
      console.log(`[数据库服务] ✓ 已回填 ${legacyNodes.length} 个审批节点的审批人配置`);
    }
  }

  /**
   * 字段级数据变更审计表 data_change_log (业务库，SQLite 适配用户提供的 MySQL DDL)：
   * json→TEXT (存 JSON 序列化值)、datetime(3)→ISO 毫秒文本、bigint→INTEGER。
   * 唯一审计表：移除 sys_document_change 与配置库旧表 sys_change_patch / sys_document_version。幂等。
   */
  private async ensureChangeVersionTables(): Promise<void> {
    for (const legacy of ['sys_change_patch', 'sys_document_version']) {
      if (await this.configDb.schema.hasTable(legacy)) {
        await this.configDb.schema.dropTable(legacy);
        console.log(`[数据库服务] ✓ 已移除配置库旧表 ${legacy} (变更记录下沉业务库)`);
      }
    }
    if (await this.businessDb.schema.hasTable('sys_document_change')) {
      await this.businessDb.schema.dropTable('sys_document_change');
      console.log('[数据库服务] ✓ 已移除业务库 sys_document_change (由 data_change_log 统一字段级审计)');
    }
    const hasLog = await this.businessDb.schema.hasTable('data_change_log');
    if (!hasLog) {
      await this.businessDb.schema.createTable('data_change_log', (table) => {
        table.increments('id').primary();
        table.string('module_code', 64).notNullable().defaultTo('');
        table.string('root_table', 64).notNullable().defaultTo('');
        table.integer('root_id').notNullable();
        table.string('table_name', 64).notNullable();
        table.integer('record_id').notNullable();
        table.string('field_name', 128).notNullable();
        table.text('new_value').nullable();
        table.integer('operator_id').nullable();
        table.integer('mock_user_id').nullable();
        table.integer('role_id').nullable();
        table.string('source', 32).notNullable();
        table.string('ref_id', 64).nullable();
        table.string('label', 255).nullable();
        table.string('op_time', 32).notNullable();
      });
      await this.businessDb.raw(`CREATE INDEX IF NOT EXISTS idx_root ON data_change_log(root_table, root_id, id)`);
      console.log('[数据库服务] ✓ 已创建业务库 data_change_log 字段级审计表');
    }
  }

  /**
   * 兼容存量业务库：将 orders 升级为版本化主表 (logical_id + version + 数值 status)。
   * SQLite 无法 ALTER 删除内联 UNIQUE / 改列类型，需重建表并回填 (首版 logical_id=id, version=1, status=0)。
   * 同时为配置库补充 logical_id/version 字段元数据与权限。幂等：以 orders.logical_id 是否存在判定。
   */
  private async ensureOrderVersioning(): Promise<void> {
    const hasOrders = await this.businessDb.schema.hasTable('orders');
    if (!hasOrders) return;
    const hasLogical = await this.businessDb.schema.hasColumn('orders', 'logical_id');
    if (!hasLogical) {
      await this.businessDb.raw(`CREATE TABLE orders_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        logical_id INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        order_no VARCHAR(64) NOT NULL,
        customer_id INTEGER,
        amount DECIMAL(12,2) DEFAULT 0,
        status INTEGER NOT NULL DEFAULT 0,
        remark VARCHAR(512),
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`);
      await this.businessDb.raw(`INSERT INTO orders_new (id, logical_id, version, order_no, customer_id, amount, status, remark, created_at, updated_at)
        SELECT id, id, 1, order_no, customer_id, amount, 0, remark, created_at, updated_at FROM orders`);
      await this.businessDb.raw(`DROP TABLE orders`);
      await this.businessDb.raw(`ALTER TABLE orders_new RENAME TO orders`);
      await this.businessDb.raw(`CREATE UNIQUE INDEX ux_orders_logical_version ON orders(logical_id, version)`);
      await this.businessDb.raw(`CREATE UNIQUE INDEX ux_orders_one_in_approval ON orders(logical_id) WHERE status > 0 AND status < 99`);
      await this.businessDb.raw(`CREATE INDEX idx_orders_customer ON orders(customer_id)`);
      await this.businessDb.raw(`CREATE INDEX idx_orders_status ON orders(status)`);
      console.log('[数据库服务] ✓ orders 已升级为版本化主表 (logical_id/version/数值 status)');
    }

    // 生命周期归档值对齐 workflow 宏状态：100→99、-100→-99 (幂等)；重建「单在途」部分索引 (<99)
    await this.businessDb.raw(`UPDATE orders SET status = 99 WHERE status = 100`);
    await this.businessDb.raw(`UPDATE orders SET status = -99 WHERE status = -100`);
    await this.businessDb.raw(`DROP INDEX IF EXISTS ux_orders_one_in_approval`);
    await this.businessDb.raw(`CREATE UNIQUE INDEX ux_orders_one_in_approval ON orders(logical_id) WHERE status > 0 AND status < 99`);

    // 配置库：补充 logical_id/version 字段元数据 + 权限，status 改数值类型
    const ordersTable = await this.configDb('table_meta').where('table_name', 'orders').first();
    if (ordersTable) {
      for (const col of [{ name: 'logical_id', label: '逻辑ID' }, { name: 'version', label: '版本' }]) {
        const exists = await this.configDb('field_meta')
          .where({ table_meta_id: ordersTable.id, column_name: col.name }).first();
        if (!exists) {
          const [fid] = await this.configDb('field_meta').insert({
            table_meta_id: ordersTable.id, column_name: col.name, label: col.label, data_type: 'NUMBER', is_required: 0,
          });
          const roles = await this.configDb('role').select('code');
          for (const r of roles) {
            await this.configDb('field_permission').insert({
              field_meta_id: fid, role_code: r.code, perm_value: r.code === 'admin' ? 7 : 4,
            });
          }
        }
      }
      await this.configDb('field_meta')
        .where({ table_meta_id: ordersTable.id, column_name: 'status' })
        .update({ data_type: 'NUMBER', label: '单据状态' });
      // editor 对 status 降为只读 (生命周期由审批驱动)
      const statusField = await this.configDb('field_meta')
        .where({ table_meta_id: ordersTable.id, column_name: 'status' }).first();
      if (statusField) {
        await this.configDb('field_permission')
          .where({ field_meta_id: statusField.id, role_code: 'editor' }).update({ perm_value: 4 });
      }
    }
  }

  /**
   * 兼容存量配置库：为审批实例补充 baseline 列 (提交时业务快照，供变更对比)。幂等。
   */
  private async ensureApprovalBaseline(): Promise<void> {
    const hasColumn = await this.configDb.schema.hasColumn('sys_approval_instance', 'baseline');
    if (!hasColumn) {
      await this.configDb.schema.alterTable('sys_approval_instance', (table) => {
        table.text('baseline').nullable();
      });
      console.log('[数据库服务] ✓ 已为 sys_approval_instance 补充 baseline 列');
    }
  }

  /**
   * 兼容存量配置库：创建用户注册表 sys_user 并播种 (幂等)。
   * 用户名录的事实来源，替代前端模拟身份与后端工作流临时桥接。
   */
  private async ensureUserRegistry(): Promise<void> {
    // 同步种子角色显示名 (存量库可能仍是旧名 管理员/编辑员/查看员)，保证接口名录一致
    const roleNames = [
      { code: 'admin', name: '系统管理员' },
      { code: 'editor', name: '订单编辑员' },
      { code: 'viewer', name: '订单查看员' },
      { code: 'order_operator', name: '订单经办人' },
      { code: 'order_manager', name: '订单主管' },
      { code: 'finance_reviewer', name: '财务审核员' },
    ];
    for (const r of roleNames) {
      const updated = await this.configDb('role').where('code', r.code).whereNot('name', r.name).update({ name: r.name });
      if (updated > 0) console.log(`[数据库服务] ✓ 已同步角色名称: ${r.code} → ${r.name}`);
    }

    const hasTable = await this.configDb.schema.hasTable('sys_user');
    if (!hasTable) {
      await this.configDb.schema.createTable('sys_user', (table) => {
        table.increments('id').primary();
        table.string('code', 64).notNullable().unique();
        table.string('name', 128).notNullable();
        table.string('role_code', 64).notNullable();
        table.string('avatar_text', 16).nullable();
        table.string('description', 255).nullable();
        table.boolean('is_system').defaultTo(0);
        table.timestamp('created_at').defaultTo(this.configDb.fn.now());
        table.timestamp('updated_at').defaultTo(this.configDb.fn.now());
      });
      console.log('[数据库服务] ✓ 已创建 sys_user 用户注册表');
    }

    const count = await this.configDb('sys_user').count<{ count: number }[]>({ count: '*' }).first();
    if (Number(count?.count ?? 0) === 0) {
      await this.configDb('sys_user').insert([
        { code: 'admin_sys', name: '系统管理员', role_code: 'admin', avatar_text: '管', description: '系统预置', is_system: 1 },
        { code: 'order_editor', name: '订单编辑员', role_code: 'editor', avatar_text: '编', description: '订单业务操作', is_system: 0 },
        { code: 'order_viewer', name: '订单查看员', role_code: 'viewer', avatar_text: '查', description: '订单数据查看', is_system: 0 },
        { code: 'order_operator', name: '订单经办人', role_code: 'order_operator', avatar_text: '经', description: '提交订单申请', is_system: 0 },
        { code: 'order_manager_user', name: '订单主管', role_code: 'order_manager', avatar_text: '主', description: '审核订单申请', is_system: 0 },
        { code: 'finance_reviewer_user', name: '财务审核员', role_code: 'finance_reviewer', avatar_text: '财', description: '复核订单金额', is_system: 0 },
      ]);
      console.log('[数据库服务] ✓ 已播种系统用户名录');
    }
  }
}

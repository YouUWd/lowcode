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
      await this.ensureWorkflowApprovalConfig();
      await this.ensureUserRegistry();
      await this.ensureApprovalBaseline();
      await this.ensureChangeVersionTables();

    } catch (error) {
      console.error('[数据库服务] 初始化过程中发生错误:', error);
      throw error;
    }

    console.log('[数据库服务] ========== 所有数据库初始化完成 ==========\n');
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
      await new Promise<void>((resolve, reject) => {
        // 对于 sqlite3 driver，connection 有 exec 方法可以执行包含多个用分号隔开的 SQL 语句
        connection.exec(sql, (err: any) => {
          if (err) reject(err);
          else resolve();
        });
      });
    } finally {
      db.client.releaseConnection(connection);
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
   * 兼容存量配置库：创建变更详情 (sys_change_patch) 与单据版本 (sys_document_version) 表。幂等。
   */
  private async ensureChangeVersionTables(): Promise<void> {
    const hasPatch = await this.configDb.schema.hasTable('sys_change_patch');
    if (!hasPatch) {
      await this.configDb.schema.createTable('sys_change_patch', (table) => {
        table.increments('id').primary();
        table.string('business_no', 50).notNullable();
        table.string('module_id', 50).notNullable();
        table.string('target_entity', 100).notNullable();
        table.string('target_record_id', 100).notNullable();
        table.text('baseline').nullable();
        table.text('patch').notNullable();
        table.string('status', 20).defaultTo('PENDING');
        table.integer('version_id').nullable();
        table.timestamp('created_at').defaultTo(this.configDb.fn.now());
        table.timestamp('applied_at').nullable();
      });
      console.log('[数据库服务] ✓ 已创建 sys_change_patch 变更详情表');
    }
    const hasVersion = await this.configDb.schema.hasTable('sys_document_version');
    if (!hasVersion) {
      await this.configDb.schema.createTable('sys_document_version', (table) => {
        table.increments('id').primary();
        table.string('module_id', 50).notNullable();
        table.string('target_entity', 100).notNullable();
        table.string('target_record_id', 100).notNullable();
        table.integer('version_no').notNullable();
        table.string('business_no', 50).nullable();
        table.integer('patch_id').nullable();
        table.text('snapshot').notNullable();
        table.text('change_summary').nullable();
        table.string('source', 20).defaultTo('APPROVAL');
        table.string('operator', 64).nullable();
        table.timestamp('created_at').defaultTo(this.configDb.fn.now());
        table.unique(['target_entity', 'target_record_id', 'version_no']);
      });
      console.log('[数据库服务] ✓ 已创建 sys_document_version 单据版本表');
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

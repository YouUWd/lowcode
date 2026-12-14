import { Module, Global } from '@nestjs/common';
import { DatabaseService } from './database.service';
import knex from 'knex';
import * as fs from 'fs';
import * as path from 'path';

// Ensure data directory exists
const dataDir = path.join(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
  console.log('[数据库模块] 创建数据目录:', dataDir);
}

// 与原 sqlite3 驱动默认行为一致；切换驱动不改变已有关系约束语义。
const sqlitePool = {
  afterCreate(connection: any, done: (err: Error | null, conn: any) => void) {
    try {
      connection.pragma('foreign_keys = OFF');
      done(null, connection);
    } catch (error) {
      done(error as Error, connection);
    }
  },
};

// Create config database Knex instance
const configKnex = knex({
  client: 'better-sqlite3',
  connection: {
    filename: path.join(dataDir, 'config.db'),
  },
  useNullAsDefault: true,
  pool: sqlitePool,
});

// Create business database Knex instance
const businessKnex = knex({
  client: 'better-sqlite3',
  connection: {
    filename: path.join(dataDir, 'business.db'),
  },
  useNullAsDefault: true,
  pool: sqlitePool,
});

/**
 * 数据库模块
 * 
 * 统一管理两个独立的数据库连接：
 * 
 * 1. **配置数据库 (config.db)**
 *    - 通过 'CONFIG_DB' token 注入，使用 @Inject('CONFIG_DB') 访问
 *    - 存储：模块/表/字段元数据、关系、角色与列权限、审批流引擎数据
 *    - 表：module_meta, datasource_meta, table_meta, module_table_meta,
 *          field_meta, relation, relation_field_meta, role, field_permission,
 *          sys_approval_chain_config / instance / task / log
 * 
 * 2. **业务数据库 (business.db)**
 *    - 通过 'BUSINESS_DB' token 注入，使用 @Inject('BUSINESS_DB') 访问
 *    - 存储：Order 模块演示业务数据
 *    - 表：orders, order_items, customer_profiles, tags, order_tags
 * 
 * 使用 @Global() 装饰器，使数据库连接在整个应用中可用，无需在每个模块中重复导入
 */
@Global()
@Module({
  providers: [
    DatabaseService,
    {
      provide: 'CONFIG_DB',
      useValue: configKnex,
    },
    {
      provide: 'BUSINESS_DB',
      useValue: businessKnex,
    },
  ],
  exports: [DatabaseService, 'CONFIG_DB', 'BUSINESS_DB'],
})
export class DatabaseModule {}

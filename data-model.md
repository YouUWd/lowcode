# Lumina 当前数据模型

数据模型来自 `lumina-server/sql/init_config.sql` 与 `init_business.sql`。未发现 Entity/ORM model classes；DDL 是 schema 的主要来源，服务通过 Knex 表名操作。

## 存储边界

- `config.db`：应用配置、元数据、关系、权限和审批实例数据。
- `business.db`：当前订单演示业务数据。
- 两库分别由 `CONFIG_DB`、`BUSINESS_DB` Knex 实例管理。配置库的 datasource 元数据指向业务库文件，但当前连接实现仍建立两份 SQLite 连接。

## 配置库实体

| 表 | 字段（名称: 类型；PK/FK/约束） | 关系/说明 |
|---|---|---|
| `module_meta` | `id VARCHAR(64)` PK, `name VARCHAR(128)` NOT NULL, `description VARCHAR(512)`, `created_at DATETIME`, `updated_at DATETIME` | 模块定义 |
| `datasource_meta` | `id INTEGER` PK AUTOINCREMENT, `name VARCHAR(64)` UNIQUE NOT NULL, `db_type VARCHAR(16)` NOT NULL DEFAULT MYSQL, `host VARCHAR(128)` NOT NULL, `port INTEGER` NOT NULL, `schema_name VARCHAR(64)` NOT NULL, `username VARCHAR(64)` NOT NULL, `password_enc VARCHAR(512)` NOT NULL, `created_at DATETIME` NOT NULL | 数据源注册 |
| `table_meta` | `id INTEGER` PK AUTOINCREMENT, `datasource_id INTEGER` NOT NULL FK→datasource_meta.id, `table_name VARCHAR(64)` NOT NULL, `display_name VARCHAR(128)`, `primary_column VARCHAR(64)`, `created_at DATETIME`, `updated_at DATETIME` | UNIQUE(datasource_id, table_name) |
| `module_table_meta` | `id INTEGER` PK AUTOINCREMENT, `module_id VARCHAR(64)` NOT NULL FK→module_meta.id, `table_meta_id INTEGER` NOT NULL FK→table_meta.id, `sort_order INTEGER` NOT NULL DEFAULT 0 | UNIQUE(module_id, table_meta_id)，模块与表绑定 |
| `field_meta` | `id INTEGER` PK AUTOINCREMENT, `table_meta_id INTEGER` NOT NULL FK→table_meta.id, `column_name VARCHAR(64)` NOT NULL, `label VARCHAR(64)`, `data_type VARCHAR(32)` NOT NULL, `is_required INTEGER` NOT NULL DEFAULT 0, `created_at DATETIME`, `updated_at DATETIME` | UNIQUE(table_meta_id, column_name)；is_required 驱动前端必填校验 |
| `relation` | `id INTEGER` PK AUTOINCREMENT, `name VARCHAR(64)` NOT NULL, `created_at DATETIME` | 关系主记录 |
| `relation_field_meta` | `id INTEGER` PK AUTOINCREMENT, `relation_id INTEGER` NOT NULL FK→relation.id, `field_meta_id INTEGER` NOT NULL FK→field_meta.id, `cardinality VARCHAR(1)` NOT NULL | UNIQUE(relation_id, field_meta_id)，cardinality='1'/'N' |
| `role` | `id INTEGER` PK AUTOINCREMENT, `code VARCHAR(64)` UNIQUE NOT NULL, `name VARCHAR(128)` | 角色定义；种子含数据角色 admin/editor/viewer 与流程角色 order_operator/order_manager/finance_reviewer（流程角色全字段只读 4） |
| `field_permission` | `id INTEGER` PK AUTOINCREMENT, `field_meta_id INTEGER` NOT NULL, `role_code VARCHAR(64)` NOT NULL, `perm_value INTEGER` NOT NULL | UNIQUE(field_meta_id, role_code)；DDL 未声明 FK |
| `sys_approval_chain_config` | `id INTEGER` PK AUTOINCREMENT, `module_id VARCHAR(50)` NOT NULL, `up_id INTEGER`, `next_id INTEGER`, `node_name VARCHAR(100)` NOT NULL, `node_type VARCHAR(50)`, `approval_rule VARCHAR(50)`, `role_target VARCHAR(50)`, `role_approval_percent INTEGER`, `parallel_branches TEXT`, `re_approval_strategy VARCHAR(50)`, `condition VARCHAR(500)`, `is_jump BOOLEAN`, timestamps | 流程模板节点 |
| `sys_approval_instance` | `business_no VARCHAR(50)` PK, `module_id VARCHAR(50)` NOT NULL, `title VARCHAR(255)` NOT NULL, `target_entity VARCHAR(100)`, `target_record_id VARCHAR(100)`, `action_type VARCHAR(50)`, `reason VARCHAR(500)`, `payload TEXT`, `macro_status INTEGER`, `submitter_id VARCHAR(50)` NOT NULL, timestamps | 审批实例 |
| `sys_approval_task` | `id INTEGER` PK AUTOINCREMENT, `business_no VARCHAR(50)` NOT NULL FK→instance.business_no ON DELETE CASCADE, `node_id INTEGER` NOT NULL, `branch_id VARCHAR(50)`, `status VARCHAR(50)`, `approvers_list VARCHAR(1000)`, timestamps | 索引(business_no,node_id) |
| `sys_approval_log` | `id INTEGER` PK AUTOINCREMENT, `business_no VARCHAR(50)` NOT NULL, `action_type VARCHAR(50)` NOT NULL, `operator VARCHAR(100)` NOT NULL, `node_name VARCHAR(100)`, `comment VARCHAR(500)`, `is_system BOOLEAN`, timestamps | 索引(business_no) |

## 业务库实体

| 表 | 字段 | 关系/说明 |
|---|---|---|
| `customer_profiles` | `id INTEGER` PK AUTOINCREMENT, `name VARCHAR(128)` NOT NULL, `level VARCHAR(32)` DEFAULT REGULAR, `contact_phone VARCHAR(32)` | SQL 未声明外键 |
| `orders` | `id INTEGER` PK AUTOINCREMENT, `order_no VARCHAR(64)` NOT NULL UNIQUE, `customer_id INTEGER`, `amount DECIMAL(12,2)` DEFAULT 0, `status VARCHAR(32)` DEFAULT PENDING, `remark VARCHAR(512)`, `created_at DATETIME`, `updated_at DATETIME` | 索引(customer_id)、索引(status)；对应配置关系中 customer_id→customer_profiles.id |
| `order_items` | `id INTEGER` PK AUTOINCREMENT, `order_id INTEGER` NOT NULL, `product_name VARCHAR(128)` NOT NULL, `qty INTEGER` DEFAULT 1, `price DECIMAL(10,2)` DEFAULT 0, `created_at DATETIME` | 索引(order_id)，关系 orders.id→order_items.order_id |
| `tags` | `id INTEGER` PK AUTOINCREMENT, `name VARCHAR(64)` NOT NULL | 标签实体 |
| `order_tags` | `id INTEGER` PK AUTOINCREMENT, `order_id INTEGER` NOT NULL, `tag_id INTEGER` NOT NULL | 索引(order_id)、索引(tag_id)，中间表 |

## 关系图（按配置库 seed 与业务模型）

```mermaid
erDiagram
  DATASOURCE_META ||--o{ TABLE_META : registers
  MODULE_META ||--o{ MODULE_TABLE_META : binds
  TABLE_META ||--o{ MODULE_TABLE_META : assigned
  TABLE_META ||--o{ FIELD_META : defines
  RELATION ||--|{ RELATION_FIELD_META : maps
  FIELD_META ||--o{ RELATION_FIELD_META : participates
  FIELD_META ||--o{ FIELD_PERMISSION : permission
  ROLE ||--o{ FIELD_PERMISSION : grants
  SYS_APPROVAL_INSTANCE ||--o{ SYS_APPROVAL_TASK : creates
  ORDERS ||--o{ ORDER_ITEMS : contains
  CUSTOMER_PROFILES ||--o{ ORDERS : customer
  ORDERS ||--o{ ORDER_TAGS : tagged
  TAGS ||--o{ ORDER_TAGS : linked
```

DDL 中业务库未声明上述业务 FK；关系来自 config 库的 relation seed。图中 role/permission 的关系同样是概念关联，DDL 未建 FK。

## 关键实体

- `module_meta`：模块定义，是 `module_table_meta` 的归属端。
- `table_meta` / `field_meta`：物理表和列的配置化描述，支撑动态查询和 ER 图。
- `relation` / `relation_field_meta`：用字段参与记录与 1/N 基数描述表关系。
- `field_permission`：按字段与角色记录位掩码权限。
- `sys_approval_instance`：承载审批业务号、载荷、目标记录与宏状态。
- `sys_approval_task`：按流程节点/并行分支记录待处理任务。
- `orders`：业务演示主表，与客户扩展、明细和标签关联。

## 事务边界

- WorkflowService 在配置库事务中创建实例/任务/日志，处理任务和模拟数据变化。
- DiagramService 在配置库事务中更新表/字段元数据并整体替换关系记录。
- ModulesService 与 PermissionsService 中也存在 Knex transaction 使用；具体事务步骤应按服务实现逐项确认。
- EngineService 在业务库事务中执行级联保存/删除；实际跨库操作并未由单一事务覆盖。

-- ============================================================
--  创建低代码系统配置数据库 config.db 初始化脚本 (SQLite)
-- ============================================================
--  Order 模块配置库设计说明：
--    1. module_meta         注册 'Order' 模块
--    2. table_meta          注册 5 张物理表 (orders 为主表)
--    3. module_table_meta   sort_order=1 的绑定即模块主表，其余为关联表
--    4. field_meta          字段字典 (label 用于前端列头/表单, is_required 驱动必填校验)
--    5. relation*           以字段参与记录 + 1/N 基数描述表关系：
--                           orders 1:N order_items        (SUB)
--                           orders N:1 customer_profiles  (JOIN)
--                           orders 1:N order_tags N:1 tags (N:M)
--    6. role/field_permission  位掩码列级权限 (1=UPDATE, 2=CREATE, 4=READ)
--                           数据角色: admin / editor / viewer
--                           流程角色: order_operator / order_manager / finance_reviewer
--    7. sys_approval_*      审批流引擎表 + Order 演示审批链
-- ============================================================

-- ============================================================
-- 元数据表结构
-- ============================================================

-- 模块元数据表
CREATE TABLE IF NOT EXISTS module_meta (
    id          VARCHAR(64)  PRIMARY KEY,
    name        VARCHAR(128) NOT NULL,
    description VARCHAR(512),
    created_at  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME     DEFAULT CURRENT_TIMESTAMP
);

-- 数据源配置表
CREATE TABLE IF NOT EXISTS datasource_meta (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         VARCHAR(64)  NOT NULL UNIQUE,
    db_type      VARCHAR(16)  NOT NULL DEFAULT 'MYSQL',
    host         VARCHAR(128) NOT NULL,
    port         INTEGER      NOT NULL,
    schema_name  VARCHAR(64)  NOT NULL,
    username     VARCHAR(64)  NOT NULL,
    password_enc VARCHAR(512) NOT NULL,
    created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 全局物理表定义
CREATE TABLE IF NOT EXISTS table_meta (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    datasource_id  INTEGER      NOT NULL,
    table_name     VARCHAR(64)  NOT NULL,
    display_name   VARCHAR(128),
    primary_column VARCHAR(64),
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(datasource_id, table_name),
    FOREIGN KEY (datasource_id) REFERENCES datasource_meta (id)
);

-- 模块表绑定关系
CREATE TABLE IF NOT EXISTS module_table_meta (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    module_id      VARCHAR(64)  NOT NULL,
    table_meta_id  INTEGER      NOT NULL,
    sort_order     INTEGER      NOT NULL DEFAULT 0,
    UNIQUE(module_id, table_meta_id),
    FOREIGN KEY (module_id) REFERENCES module_meta (id),
    FOREIGN KEY (table_meta_id) REFERENCES table_meta (id)
);

-- 全局字段定义
-- is_required: 1 表示业务必填列 (对应物理表 NOT NULL 且无默认值的业务列)，
--              由前端动态表单做必填校验；id/外键/时间戳等系统列保持 0。
CREATE TABLE IF NOT EXISTS field_meta (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    table_meta_id INTEGER      NOT NULL,
    column_name   VARCHAR(64)  NOT NULL,
    label         VARCHAR(64),
    data_type     VARCHAR(32)  NOT NULL,
    is_required   INTEGER      NOT NULL DEFAULT 0,
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(table_meta_id, column_name),
    FOREIGN KEY (table_meta_id) REFERENCES table_meta (id)
);

-- 全局关系定义 (关系主体)
CREATE TABLE IF NOT EXISTS relation (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              VARCHAR(64)  NOT NULL,
    created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 全局关系字段映射 (拆分为单侧字段记录)
CREATE TABLE IF NOT EXISTS relation_field_meta (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    relation_id       INTEGER      NOT NULL,
    field_meta_id     INTEGER      NOT NULL,
    cardinality       VARCHAR(1)   NOT NULL, -- '1' 或 'N'
    UNIQUE(relation_id, field_meta_id),
    FOREIGN KEY (relation_id) REFERENCES relation (id),
    FOREIGN KEY (field_meta_id) REFERENCES field_meta (id)
);

-- ============================================================
-- 权限管理表结构
-- ============================================================

-- 系统角色表 (数据角色 + 审批流程角色统一注册)
CREATE TABLE IF NOT EXISTS role (
    id   INTEGER      PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(64)  UNIQUE NOT NULL,
    name VARCHAR(128)
);

-- 系统用户注册表 (人员名录的事实来源；替代前端模拟身份与后端临时桥接)
CREATE TABLE IF NOT EXISTS sys_user (
    id          INTEGER      PRIMARY KEY AUTOINCREMENT,
    code        VARCHAR(64)  UNIQUE NOT NULL,   -- 人员标识 (如 order_manager_user)
    name        VARCHAR(128) NOT NULL,          -- 显示名
    role_code   VARCHAR(64)  NOT NULL,          -- 所属角色 (role.code)
    avatar_text VARCHAR(16),                    -- 头像文字
    description VARCHAR(255),                   -- 职责描述
    is_system   BOOLEAN      DEFAULT 0,         -- 系统预置 (如管理员)
    created_at  DATETIME     DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME     DEFAULT CURRENT_TIMESTAMP
);

-- 全局字段权限表
CREATE TABLE IF NOT EXISTS field_permission (
    id            INTEGER      PRIMARY KEY AUTOINCREMENT,
    field_meta_id INTEGER      NOT NULL,
    role_code     VARCHAR(64)  NOT NULL,
    perm_value    INTEGER      NOT NULL,
    UNIQUE(field_meta_id, role_code)
);

-- ============================================================
-- 元数据及初始化业务数据导入
-- ============================================================

-- 导入模块元数据
INSERT INTO module_meta (id, name, description) VALUES
('Order', '订单模块', '包含订单主表、订单明细从表及标签多对多关联的演示模块');

-- 导入默认数据源 (指向 business.db)
INSERT INTO datasource_meta (id, name, db_type, host, port, schema_name, username, password_enc) VALUES
(1, 'local_sqlite_biz', 'SQLITE', 'localhost', 0, 'business.db', '', '');

-- 导入表元数据
INSERT INTO table_meta (id, datasource_id, table_name, display_name, primary_column) VALUES
(1, 1, 'orders',            '订单主表',   'id'),
(2, 1, 'order_items',       '订单明细表', 'id'),
(3, 1, 'customer_profiles', '客户扩展表', 'id'),
(4, 1, 'tags',              '标签表',     'id'),
(5, 1, 'order_tags',        '订单标签表', 'id');

-- 绑定模块表 (sort_order=1 为主表)
INSERT INTO module_table_meta (module_id, table_meta_id, sort_order) VALUES
('Order', 1, 1),
('Order', 2, 2),
('Order', 3, 3),
('Order', 4, 4),
('Order', 5, 5);

-- 导入字段元数据
-- orders (order_no 业务必填)
INSERT INTO field_meta (id, table_meta_id, column_name, label, data_type, is_required) VALUES
(1, 1, 'id',         '编号',     'NUMBER',   0),
(2, 1, 'order_no',   '订单号',   'STRING',   1),
(3, 1, 'customer_id','客户ID',   'NUMBER',   0),
(4, 1, 'amount',     '金额',     'DECIMAL',  0),
(5, 1, 'status',     '单据状态', 'NUMBER',   0),
(6, 1, 'remark',     '备注',     'STRING',   0),
(7, 1, 'created_at', '创建时间', 'DATETIME', 0),
(8, 1, 'updated_at', '更新时间', 'DATETIME', 0),
(24, 1, 'logical_id','逻辑ID',   'NUMBER',   0),
(25, 1, 'version',   '版本',     'NUMBER',   0);

-- order_items (product_name 业务必填; order_id 由级联保存自动注入)
INSERT INTO field_meta (id, table_meta_id, column_name, label, data_type, is_required) VALUES
(9,  2, 'id',           '编号',     'NUMBER',   0),
(10, 2, 'order_id',     '订单ID',   'NUMBER',   0),
(11, 2, 'product_name', '商品名称', 'STRING',   1),
(12, 2, 'qty',          '数量',     'NUMBER',   0),
(13, 2, 'price',        '单价',     'DECIMAL',  0),
(14, 2, 'created_at',   '创建时间', 'DATETIME', 0);

-- customer_profiles (name 业务必填)
INSERT INTO field_meta (id, table_meta_id, column_name, label, data_type, is_required) VALUES
(15, 3, 'id',            '档案ID',   'NUMBER', 0),
(16, 3, 'name',          '客户姓名', 'STRING', 1),
(17, 3, 'level',         '客户级别', 'STRING', 0),
(18, 3, 'contact_phone', '联系电话', 'STRING', 0);

-- tags (name 业务必填)
INSERT INTO field_meta (id, table_meta_id, column_name, label, data_type, is_required) VALUES
(19, 4, 'id',   '标签ID',   'NUMBER', 0),
(20, 4, 'name', '标签名称', 'STRING', 1);

-- order_tags (纯中间表, 双外键均由级联保存维护)
INSERT INTO field_meta (id, table_meta_id, column_name, label, data_type, is_required) VALUES
(21, 5, 'id',       '主键ID',   'NUMBER', 0),
(22, 5, 'order_id', '订单ID',   'NUMBER', 0),
(23, 5, 'tag_id',   '标签ID',   'NUMBER', 0);

-- 导入关系元数据
INSERT INTO relation (id, name) VALUES
(1, 'orders-order_items'),
(2, 'orders-customer_profiles'),
(3, 'orders-order_tags'),
(4, 'tags-order_tags');

-- 导入关系字段映射数据
INSERT INTO relation_field_meta (relation_id, field_meta_id, cardinality) VALUES
-- 1: orders-order_items (1:N)
(1, 1,  '1'), -- orders.id
(1, 10, 'N'), -- order_items.order_id
-- 2: orders-customer_profiles (N:1)
(2, 3,  'N'), -- orders.customer_id
(2, 15, '1'), -- customer_profiles.id
-- 3: orders-order_tags (1:N)
(3, 1,  '1'), -- orders.id
(3, 22, 'N'), -- order_tags.order_id
-- 4: tags-order_tags (1:N)
(4, 19, '1'), -- tags.id
(4, 23, 'N'); -- order_tags.tag_id

-- ============================================================
-- 权限初始化数据导入 (白名单)
-- ============================================================

-- 数据角色 (数据中心 CRUD 模拟身份)
INSERT INTO role (code, name) VALUES
('admin',  '系统管理员'),
('editor', '订单编辑员'),
('viewer', '订单查看员');

-- 审批流程角色 (与 sys_approval_chain_config.role_target 及前端流程身份对齐)
INSERT INTO role (code, name) VALUES
('order_operator',   '订单经办人'),
('order_manager',    '订单主管'),
('finance_reviewer', '财务审核员');

-- 系统用户种子 (与前端 identity 名录对齐；code 为人员标识，role_code 映射角色)
INSERT INTO sys_user (code, name, role_code, avatar_text, description, is_system) VALUES
('admin_sys',             '系统管理员',   'admin',            '管', '系统预置',       1),
('order_editor',          '订单编辑员',   'editor',           '编', '订单业务操作',   0),
('order_viewer',          '订单查看员',   'viewer',           '查', '订单数据查看',   0),
('order_operator',        '订单经办人',   'order_operator',   '经', '提交订单申请',   0),
('order_manager_user',    '订单主管',     'order_manager',    '主', '审核订单申请',   0),
('finance_reviewer_user', '财务审核员',   'finance_reviewer', '财', '复核订单金额',   0);

-- 1. admin 角色配置所有字段 7 (rwu) 权限
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'admin', 7 FROM field_meta;

-- 2. editor 角色配置权限
-- orders 表、order_items 表与 tags 表配置可写列 7 (rwu)
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'editor', 7 FROM field_meta 
WHERE table_meta_id IN (1, 2, 4)
  AND column_name NOT IN ('id', 'order_id', 'amount', 'status', 'logical_id', 'version', 'created_at', 'updated_at');

-- 特殊字段权限 (status/logical_id/version 为系统/生命周期列, 只读)
INSERT INTO field_permission (field_meta_id, role_code, perm_value) VALUES
(1, 'editor', 4),
(4, 'editor', 6),
(5, 'editor', 4),
(7, 'editor', 4),
(8, 'editor', 4),
(9, 'editor', 4),
(10, 'editor', 4),
(14, 'editor', 4),
(19, 'editor', 4),
(24, 'editor', 4),
(25, 'editor', 4);

-- customer_profiles (JOIN 表) 全只读 (4)
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'editor', 4 FROM field_meta WHERE table_meta_id = 3;

-- 3. viewer 角色配置权限 (所有字段只读 4，除 remark 字段不做配置，使其默认无权限)
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'viewer', 4 FROM field_meta
WHERE column_name != 'remark';

-- 4. 审批流程角色配置权限 (全字段只读 4：经办人/审批人可查阅订单上下文，
--    但不通过数据中心直接写业务数据，写入统一走审批生效链路)
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'order_operator', 4 FROM field_meta;
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'order_manager', 4 FROM field_meta;
INSERT INTO field_permission (field_meta_id, role_code, perm_value)
SELECT id, 'finance_reviewer', 4 FROM field_meta;


-- ============================================================
-- 审批流核心引擎表 (Workflow Engine)
-- ============================================================

-- 1. 审批流模板定义表
CREATE TABLE IF NOT EXISTS sys_approval_chain_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    module_id VARCHAR(50) NOT NULL,
    up_id INTEGER DEFAULT 0,
    next_id INTEGER DEFAULT 0,
    node_name VARCHAR(100) NOT NULL,
    node_type VARCHAR(50) DEFAULT 'user_task',
    approval_rule VARCHAR(50) DEFAULT NULL,
    role_target VARCHAR(50) DEFAULT NULL,
    -- 审批人配置 (平台按配置生成多审批人任务并执行或签/会签)
    approver_type VARCHAR(20) DEFAULT 'role',   -- role | user
    approvers TEXT DEFAULT NULL,                -- JSON {roles:[...], users:[...]}
    approve_mode VARCHAR(10) DEFAULT 'OR',      -- OR(或签) | AND(会签)
    role_approval_percent INTEGER DEFAULT NULL,
    parallel_branches TEXT DEFAULT NULL,
    re_approval_strategy VARCHAR(50) DEFAULT 'strict_reset',
    condition VARCHAR(500) DEFAULT NULL,
    is_jump BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. 统一流程实例表 (承载所有业务的草稿与宏观状态)
CREATE TABLE IF NOT EXISTS sys_approval_instance (
    business_no VARCHAR(50) PRIMARY KEY,
    module_id VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    target_entity VARCHAR(100) DEFAULT NULL,
    target_record_id VARCHAR(100) DEFAULT NULL,
    action_type VARCHAR(50) DEFAULT 'CUSTOM',
    reason VARCHAR(500) DEFAULT NULL,
    payload TEXT DEFAULT NULL,
    baseline TEXT DEFAULT NULL,
    macro_status INTEGER DEFAULT 1,
    submitter_id VARCHAR(50) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 变更详情独立存储：结构化 field-level patch，审批通过后应用到单据
CREATE TABLE IF NOT EXISTS sys_change_patch (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_no VARCHAR(50) NOT NULL,
    module_id VARCHAR(50) NOT NULL,
    target_entity VARCHAR(100) NOT NULL,
    target_record_id VARCHAR(100) NOT NULL,
    baseline TEXT DEFAULT NULL,
    patch TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'PENDING',
    version_id INTEGER DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    applied_at DATETIME DEFAULT NULL
);

-- 单据版本登记：版本数据即业务表版本行 (orders.logical_id + version)，本表仅登记元数据。
-- 审批完结 (status=100) 或还原 (RESTORE) 时登记一条；草稿/取消版本不登记。
CREATE TABLE IF NOT EXISTS sys_document_version (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    module_id VARCHAR(50) NOT NULL,
    target_entity VARCHAR(100) NOT NULL,
    target_record_id VARCHAR(100) NOT NULL,   -- = logical_id
    version_no INTEGER NOT NULL,
    business_no VARCHAR(50) DEFAULT NULL,
    patch_id INTEGER DEFAULT NULL,
    change_summary TEXT DEFAULT NULL,
    source VARCHAR(20) DEFAULT 'APPROVAL',    -- APPROVAL / RESTORE
    operator VARCHAR(64) DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(target_entity, target_record_id, version_no)
);

-- 3. 审批流运行实例任务表 (微观流转追踪)
CREATE TABLE IF NOT EXISTS sys_approval_task (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_no VARCHAR(50) NOT NULL,
    node_id INTEGER NOT NULL,
    branch_id VARCHAR(50) DEFAULT NULL,
    -- 任务指派对象 (按审批人配置逐人/逐角色生成)
    assignee VARCHAR(100) DEFAULT NULL,
    assignee_type VARCHAR(20) DEFAULT NULL,     -- role | user
    status VARCHAR(50) DEFAULT 'PENDING',
    approvers_list VARCHAR(1000) DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (business_no) REFERENCES sys_approval_instance(business_no) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sys_approval_task_business_node ON sys_approval_task(business_no, node_id);

-- 4. 审批流执行日志表 (持久化流转轨迹)
CREATE TABLE IF NOT EXISTS sys_approval_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_no VARCHAR(50) NOT NULL,
    action_type VARCHAR(50) NOT NULL,
    operator VARCHAR(100) NOT NULL,
    node_name VARCHAR(100) DEFAULT NULL,
    comment VARCHAR(500) DEFAULT NULL,
    is_system BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sys_approval_log_business ON sys_approval_log(business_no);

-- ============================================================
-- 审批流 DEMO 种子数据 (Order 模块两级审批链)
-- ============================================================
INSERT INTO sys_approval_chain_config 
(id, module_id, up_id, next_id, node_name, node_type, role_target, approver_type, approvers, approve_mode, parallel_branches, re_approval_strategy)
VALUES 
(1, 'Order', 0, 2, '订单主管审批', 'user_task', 'order_manager', 'role', '{"roles":["order_manager"],"users":[]}', 'OR', NULL, 'strict_reset'),
(2, 'Order', 1, 0, '财务审核', 'user_task', 'finance_reviewer', 'role', '{"roles":["finance_reviewer"],"users":[]}', 'OR', NULL, 'strict_reset');

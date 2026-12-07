-- ============================================================
--  创建低代码业务数据库 business.db 初始化脚本 (SQLite)
-- ============================================================
--  Order 模块业务库设计说明：
--    orders            订单主表   (模块 MAIN 表, sort_order=1)
--    order_items       订单明细   (1:N SUB 表, orders.id -> order_items.order_id)
--    customer_profiles 客户档案   (N:1 JOIN 表, orders.customer_id -> customer_profiles.id)
--    tags              标签       (N:M RELATION 右表)
--    order_tags        订单-标签  (N:M 中间表, 双 1:N 指向 orders / tags)
--
--  外键策略：业务表不声明物理 FOREIGN KEY，表间关系由 config.db 的
--  relation / relation_field_meta 元数据描述，级联保存/删除由
--  EngineService 在事务内完成（低代码平台以元数据为唯一关系来源）。
-- ============================================================

-- ============================================================
-- 业务数据表结构
-- ============================================================

-- 客户档案扩展表 (JOIN 参考表, 对 editor 只读)
CREATE TABLE IF NOT EXISTS customer_profiles (
    id             INTEGER      PRIMARY KEY AUTOINCREMENT,
    logical_id     INTEGER,
    name           VARCHAR(128) NOT NULL,
    level          VARCHAR(32)  DEFAULT 'REGULAR',
    contact_phone  VARCHAR(32)
);

-- 订单主表 (MAIN, 版本化)
--   logical_id : 单据逻辑 id (跨版本不变, 首版 = id)
--   version    : 版本号 (从 1 递增)
--   status     : 单据生命周期 0 等待提交 / (0,99) 审批步骤 / 99 审批完结 / -99 取消
--                99 与 -99 即「归档」冻结禁改; 当前版本 = 同 logical_id 下 status<>-99 的最新 version
--   子表 order_items / 中间表 order_tags 的 order_id 指向「版本专属物理 id」, 天然按版本分区
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER       PRIMARY KEY AUTOINCREMENT,
    logical_id  INTEGER       NOT NULL,
    version     INTEGER       NOT NULL DEFAULT 1,
    order_no    VARCHAR(64)   NOT NULL,
    customer_id INTEGER,
    amount      DECIMAL(12,2) DEFAULT 0,
    status      INTEGER       NOT NULL DEFAULT 0,
    remark      VARCHAR(512),
    created_at  DATETIME      DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME      DEFAULT CURRENT_TIMESTAMP
);
-- 单据创建人按逻辑单据记录，版本克隆不改变；无可靠人员时保留 NULL，不猜测。
CREATE TABLE IF NOT EXISTS document_creator (
    root_table TEXT NOT NULL,
    logical_id INTEGER NOT NULL,
    creator_user_id INTEGER,
    creator_source TEXT NOT NULL DEFAULT 'actual',
    PRIMARY KEY(root_table, logical_id)
);

-- 单据内版本号唯一 (同时保证「当前版本行」唯一)
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_logical_version ON orders(logical_id, version);
-- 同一单据至多一个「审批在途」版本 (0 < status < 99)
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_one_in_approval ON orders(logical_id) WHERE status > 0 AND status < 99;
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

-- 字段级数据变更审计 (业务库自包含，唯一审计表)：每变更字段一行，只存变更后值 new_value。
-- 覆盖主表/子表/中间表；整行删除记 field_name='deleted'；status 变迁记 field_name='status'。
-- 同一次保存/审批动作的多行共享 source / ref_id / label 与操作人身份 (注册表数值 id)。
-- SQLite 适配 MySQL DDL：json→TEXT (JSON 序列化)、datetime(3)→ISO 毫秒文本、bigint→INTEGER。
CREATE TABLE IF NOT EXISTS data_change_log (
    id            INTEGER       PRIMARY KEY AUTOINCREMENT,           -- bigint PK AI
    module_code   VARCHAR(64)   NOT NULL DEFAULT '',                 -- 模块编码 (meta.id)
    root_table    VARCHAR(64)   NOT NULL DEFAULT '',                 -- 根实体表名
    root_id       INTEGER       NOT NULL,                            -- 根主表当前操作所属版本的物理 id
    table_name    VARCHAR(64)   NOT NULL,                            -- 变更发生的物理表
    record_id     INTEGER       NOT NULL,                            -- 该表物理行 id
    field_name    VARCHAR(128)  NOT NULL,                            -- 变更字段；删除行 → 'deleted'
    new_value     TEXT,                                              -- 变更后值 (JSON 序列化，只存新值)
    operator_id   INTEGER,                                           -- sys_user.id (角色直操作时空)
    mock_user_id  INTEGER,                                           -- 模拟他人时的被模拟者 id，否则空
    role_id       INTEGER,                                           -- role.id
    source        VARCHAR(32)   NOT NULL,                            -- realtime_save/save/submit/nature_switch/approval
    ref_id        VARCHAR(64),                                       -- 同批引用：审批 business_no / 审批日志 id / SAVE-时间戳
    label         VARCHAR(255),                                      -- 同批动作说明 (如 节点名-通过)
    op_time       VARCHAR(32)   NOT NULL                             -- datetime(3) 适配：ISO 毫秒时间文本
);
CREATE INDEX IF NOT EXISTS idx_root ON data_change_log(root_table, root_id, id);

-- 订单明细从表 (SUB, 1:N)
CREATE TABLE IF NOT EXISTS order_items (
    id           INTEGER       PRIMARY KEY AUTOINCREMENT,
    logical_id   INTEGER,
    order_id     INTEGER       NOT NULL,
    product_name VARCHAR(128)  NOT NULL,
    qty          INTEGER       DEFAULT 1,
    price        DECIMAL(10,2) DEFAULT 0,
    created_at   DATETIME      DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

-- 标签表 (多对多关联右表)
CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER      PRIMARY KEY AUTOINCREMENT,
    logical_id INTEGER,
    name VARCHAR(64)  NOT NULL UNIQUE
);

-- 订单-标签中间表 (N:M junction)
CREATE TABLE IF NOT EXISTS order_tags (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    logical_id INTEGER,
    order_id INTEGER NOT NULL,
    tag_id   INTEGER NOT NULL,
    UNIQUE(order_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_order_tags_order ON order_tags(order_id);
CREATE INDEX IF NOT EXISTS idx_order_tags_tag ON order_tags(tag_id);

-- ============================================================
-- 业务初始化数据导入
-- ============================================================

-- 导入客户档案扩展信息
INSERT INTO customer_profiles (name, level, contact_phone) VALUES
('张三', 'VIP',     '13800138000'),
('李四', 'GOLD',    '13900139000'),
('王五', 'REGULAR', '13700137000');

-- 导入标签
INSERT INTO tags (name) VALUES ('VIP'), ('加急'), ('退货'), ('特价'), ('赠品');

-- 导入订单主表 (amount 与明细行合计保持一致; 首版 logical_id = id, version = 1, status = 0 等待提交)
INSERT INTO orders (id, logical_id, version, order_no, customer_id, amount, status, remark) VALUES
(1, 1, 1, '20240101001', 1, 1500.00, 0, '首单客户'),
(2, 2, 1, '20240101002', 2, 3200.50, 0, '加急'),
(3, 3, 1, '20240102003', 3, 350.00,  0, NULL);

-- 导入订单从表
-- 订单1: 500 + 1000 = 1500.00
-- 订单2: 3200.50
-- 订单3: 150 * 2 + 50 = 350.00
INSERT INTO order_items (order_id, product_name, qty, price) VALUES
(1, '鼠标', 1, 500.00),
(1, '键盘', 1, 1000.00),
(2, '笔记本', 1, 3200.50),
(3, '鼠标', 2, 150.00),
(3, '鼠标垫', 1, 50.00);

-- 导入多对多关联
INSERT INTO order_tags (id, order_id, tag_id) VALUES
(1, 1, 1), (2, 1, 4),   -- 订单1: VIP, 特价
(3, 2, 2),              -- 订单2: 加急
(4, 3, 3), (5, 3, 5);   -- 订单3: 退货, 赠品

-- 演示种子由注册表人员 1 创建。
INSERT INTO document_creator(root_table, logical_id, creator_user_id) VALUES ('orders', 1, 1), ('orders', 2, 1), ('orders', 3, 1);

-- 导入种子单据的初始创建审计日志 (与正常 API 新建单据一致：逐字段记录初始值，使后续编辑回放原值正确显示「修改」)
INSERT INTO data_change_log (module_code, root_table, root_id, table_name, record_id, field_name, new_value, operator_id, mock_user_id, role_id, source, ref_id, label, op_time) VALUES
-- 订单1 (20240101001, 1500.00, 首单客户; 明细#1 鼠标, 明细#2 键盘; 标签 VIP/特价)
('Order', 'orders', 1, 'orders',      1, 'order_no',     '"20240101001"', 1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'orders',      1, 'customer_id',  '1',             1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'orders',      1, 'amount',       '1500',          1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'orders',      1, 'remark',       '"首单客户"',    1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_items', 1, 'product_name', '"鼠标"',        1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_items', 1, 'qty',          '1',             1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_items', 1, 'price',        '500',           1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_items', 2, 'product_name', '"键盘"',        1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_items', 2, 'qty',          '1',             1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_items', 2, 'price',        '1000',          1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_tags',  1, 'tag_id',       '1',             1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
('Order', 'orders', 1, 'order_tags',  2, 'tag_id',       '4',             1, NULL, 1, 'save', 'SAVE-SEED-1', '保存', '2026-12-02T10:00:57.001Z'),
-- 订单2 (20240101002, 3200.50, 加急; 明细#3 笔记本; 标签 加急)
('Order', 'orders', 2, 'orders',      2, 'order_no',     '"20240101002"', 1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'orders',      2, 'customer_id',  '2',             1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'orders',      2, 'amount',       '3200.5',        1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'orders',      2, 'remark',       '"加急"',        1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'order_items', 3, 'product_name', '"笔记本"',      1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'order_items', 3, 'qty',          '1',             1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'order_items', 3, 'price',        '3200.5',        1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
('Order', 'orders', 2, 'order_tags',  3, 'tag_id',       '2',             1, NULL, 1, 'save', 'SAVE-SEED-2', '保存', '2026-12-02T10:00:57.002Z'),
-- 订单3 (20240102003, 350.00, remark=NULL; 明细#4 鼠标, 明细#5 鼠标垫; 标签 退货/赠品)
('Order', 'orders', 3, 'orders',      3, 'order_no',     '"20240102003"', 1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'orders',      3, 'customer_id',  '3',             1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'orders',      3, 'amount',       '350',           1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_items', 4, 'product_name', '"鼠标"',        1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_items', 4, 'qty',          '2',             1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_items', 4, 'price',        '150',           1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_items', 5, 'product_name', '"鼠标垫"',      1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_items', 5, 'qty',          '1',             1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_items', 5, 'price',        '50',            1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_tags',  4, 'tag_id',       '3',             1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z'),
('Order', 'orders', 3, 'order_tags',  5, 'tag_id',       '5',             1, NULL, 1, 'save', 'SAVE-SEED-3', '保存', '2026-12-02T10:00:57.003Z');

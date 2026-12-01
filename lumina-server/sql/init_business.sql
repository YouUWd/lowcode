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
    name           VARCHAR(128) NOT NULL,
    level          VARCHAR(32)  DEFAULT 'REGULAR',
    contact_phone  VARCHAR(32)
);

-- 订单主表 (MAIN)
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER       PRIMARY KEY AUTOINCREMENT,
    order_no    VARCHAR(64)   NOT NULL UNIQUE,
    customer_id INTEGER,
    amount      DECIMAL(12,2) DEFAULT 0,
    status      VARCHAR(32)   DEFAULT 'PENDING',
    remark      VARCHAR(512),
    created_at  DATETIME      DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME      DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

-- 订单明细从表 (SUB, 1:N)
CREATE TABLE IF NOT EXISTS order_items (
    id           INTEGER       PRIMARY KEY AUTOINCREMENT,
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
    name VARCHAR(64)  NOT NULL UNIQUE
);

-- 订单-标签中间表 (N:M junction)
CREATE TABLE IF NOT EXISTS order_tags (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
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

-- 导入订单主表 (amount 与明细行合计保持一致)
INSERT INTO orders (order_no, customer_id, amount, status, remark) VALUES
('20240101001', 1, 1500.00, 'PAID',    '首单客户'),
('20240101002', 2, 3200.50, 'SHIPPED', '加急'),
('20240102003', 3, 350.00,  'PENDING', NULL);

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
INSERT INTO order_tags (order_id, tag_id) VALUES
(1, 1), (1, 4),   -- 订单1: VIP, 特价
(2, 2),            -- 订单2: 加急
(3, 3), (3, 5);   -- 订单3: 退货, 赠品

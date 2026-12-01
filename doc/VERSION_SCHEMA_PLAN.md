# 单据版本化 · 业务表调整方案（路线 A：业务表冗余版本行）

> 状态：**已实施并验证**（路线 A 落地，前后端改造完成，全量回归通过，见 §11）
> 决策：引入跨版本不变的**逻辑 id** + 从 1 递增的 **version**；版本即真实业务行，全链路复用引擎查询/脱敏/渲染。
> 修订 r2：移除 `is_current` —— 当前版本可由 version + 状态推导，无需冗余标记（§4.1）。
> 修订 r3：引入单据生命周期状态（曾命名 doc_status）。
> 修订 r4：**复用现有 `orders.status` 承载生命周期**（不再新增 doc_status）：
>   **0 草稿 / (0,100) 审批节点进行中 / 100 审批完结 / -100 取消**；**100 与 -100 冻结禁改**，冻结后再变更须生成新版本（§4.2）。
> 修订 r5（定稿）：三点定案 —— ① 子表**模型 Y**（不改 schema）；② 存量 JSON **无需物化**（版本全新重建，
>   legacy snapshot 表启动时 drop 重建为元数据登记）；③ status 取**固定值 = 审批步骤序号**（非进度百分比，§4.2）。

---

## 1. 设计原则

- **版本即记录**：每个版本是业务表里一组真实行，而非 JSON blob。版本数据可直接走 `executeQueryPayload`
  （列级脱敏、JOIN、子表级联）与 `DynamicTable`/`DynamicForm` 渲染，并可 SQL 对比 —— 修复当前 JSON 快照
  「不脱敏、不复用渲染」的短板。
- **逻辑 id 不变**：`logical_id` 是单据对外的稳定标识（审批 `target_record_id`、前端 recordId 都用它）；
  物理 `id` 是每版本行的自增主键，随版本变化。首版 `logical_id = id`，存量引用无缝兼容。
- **状态驱动生命周期**：复用 `orders.status`（数值）表达审批进度与可编辑性；**当前版本** = 同 logical_id 下
  未取消（`status <> -100`）的最新 version 行，其 status 决定能否编辑。无需 `is_current`、无需新增状态列。
- **生效历史不可变**：已生成版本行永不改数据；审批只推进**当前版本行**的 status；冻结后再变更才 INSERT 新版本行。
- **最小改动**：只改主表 `orders`（加 `logical_id` / `version` 两列 + `status` 改数值语义）；
  子表 `order_items`、中间表 `order_tags` **不改 schema**（外键指向版本专属物理 id，天然分区，详见 §3）。
- **共享字典不版本化**：`tags`、`customer_profiles` 是参考数据，跨单据共享，不参与版本化。

## 2. 表级调整总览

| 表 | 角色 | 调整 |
|---|---|---|
| `orders` | MAIN | **加 `logical_id` / `version`；`status` 由 VARCHAR 业务串改为 INTEGER 生命周期（0/(0,100)/100/-100）；去掉 `order_no` 内联 UNIQUE；加版本唯一索引 + 单在途部分唯一索引** |
| `order_items` | SUB 1:N | **不改 schema**（`order_id` 指向版本专属物理 id，天然分区） |
| `order_tags` | N:M junction | **不改 schema**（`order_id` 指向版本专属物理 id，`UNIQUE(order_id,tag_id)` 仍按版本成立） |
| `tags` | N:M 右表字典 | 不变（共享） |
| `customer_profiles` | JOIN 参考 | 不变（共享） |
| `sys_document_version`（配置库） | 版本登记 | **去掉 `snapshot` JSON**，退化为版本元数据登记（数据在业务行） |
| `sys_change_patch`（配置库） | 变更详情 | 不变（patch delta + baseline） |

## 3. 为什么子表/中间表无需加 version

关键在于**外键指向物理 id 还是逻辑 id**：

- 本方案让 `order_items.order_id` / `order_tags.order_id` 指向 **`orders.id`（版本专属物理 id）**。
- 每生成新版本 → 插入一条新 `orders` 行（新物理 id）→ 该版本的明细/标签行复制并指向这个新物理 id。
- 于是「某版本的明细」= `WHERE order_id = <该版本物理 id>`，**引擎现有子表查询代码原样复用**，无需 version 过滤。
- `order_tags` 的 `UNIQUE(order_id, tag_id)` 因 order_id 已按版本区分，跨版本不会冲突，约束无需改。

> 备选模型 X（子表也显式加 `version` 列、`order_id` 指向 logical_id）：可不经主表直接查子表版本，
> 但需改子表 schema + 引擎子表查询加 version 过滤，改动更大。**推荐模型 Y（本方案）**：改动最小、复用最多。

## 4. orders 目标 DDL

```sql
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER       PRIMARY KEY AUTOINCREMENT,  -- 物理行 id (每版本一个)
    logical_id  INTEGER       NOT NULL,                   -- 单据逻辑 id (跨版本不变, 首版=id)
    version     INTEGER       NOT NULL DEFAULT 1,         -- 版本号, 从 1 递增
    order_no    VARCHAR(64)   NOT NULL,                   -- 去掉内联 UNIQUE (历史版本可重复单号)
    customer_id INTEGER,
    amount      DECIMAL(12,2) DEFAULT 0,
    status      INTEGER       NOT NULL DEFAULT 0,         -- 生命周期: 0 草稿 / (0,100) 审批节点 / 100 完结 / -100 取消
    remark      VARCHAR(512),
    created_at  DATETIME      DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME      DEFAULT CURRENT_TIMESTAMP
);

-- 单据内版本号唯一
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_logical_version
    ON orders(logical_id, version);
-- 同一单据至多一个「审批在途」版本 (0 < status < 100)
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_one_in_approval
    ON orders(logical_id) WHERE status > 0 AND status < 100;
-- 既有查询索引保留
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status   ON orders(status);
```

「当前版本」谓词（引擎统一封装，所有业务列表/详情查询注入主表）：

```sql
WHERE status <> -100
  AND version = (SELECT MAX(o2.version) FROM orders o2
                 WHERE o2.logical_id = orders.logical_id AND o2.status <> -100)
```

`order_no` 唯一性（仅当前版本）：由**引擎写入路径校验**（创建/生成新版本前，对当前版本行查重）。
本平台写入全部经引擎且 sqlite 单连接池串行执行，无竞态；如需 DB 层兜底可加 BEFORE INSERT 触发器。

`order_items` / `order_tags` / `tags` / `customer_profiles` 的 DDL **保持现状**。

### 4.1 为什么不需要 is_current

当前版本可由 `version + status` 推导：未取消（`status <> -100`）的最新 version 行即当前版本。
status 已表达生命周期与可编辑性，再加 `is_current` 是冗余双写。

| 维度 | 带 is_current | 不带（本方案） |
|---|---|---|
| 当前行识别 | flag + 部分索引 | `status <> -100` + MAX(version)，引擎一处封装 |
| 「唯一在途审批」 | 需另行约束 | 部分唯一索引 `ux_orders_one_in_approval` 直接保证 |
| 历史行可变性 | 每次审批 UPDATE 旧行 flag | 历史版本零改动；审批仅推进当前行 status |
| schema 负担 | 额外 1 列 + 索引 | 无额外列（复用 status） |

### 4.2 单据生命周期状态机（r4，复用 orders.status）

| status | 含义 | 可编辑性 |
|---|---|---|
| `0` | 草稿 | **可直接原地保存**；可提交审批 / 发起变更 |
| `(0, 100)` | 审批节点进行中（值映射当前节点/进度） | **锁定**：禁直接编辑、禁重复发起 |
| `100` | 审批完结 | **冻结禁改**；再变更须生成新版本 |
| `-100` | 取消 | **冻结禁改**（终态） |

```
   提交审批          逐节点推进           终审通过
0 ─────────▶ (0,100) ─────────▶ (0,100) ─────────▶ 100 (冻结)
草稿            审批节点状态                        │
  ▲                                               │ 再次变更: 生成新版本(0 草稿)
  │              驳回/撤回 → -100 (取消,冻结)        ▼
  └──────────────────────────────────────  新草稿(0) → 审批 → 100
```

- **当前版本**：同 logical_id 下 `status <> -100` 的最新 version 行；其 status 即单据当前生命周期态。
- **审批进度编码（r5 定案：固定值 = 步骤序号）**：发起审批时 status 置 **1**；每通过一个节点，
  status = **当前待办节点在审批链 `orderChainNodes` 中的序号**（第 2 个节点待办 → 2，第 3 个 → 3 …）；
  终审通过 → **100**。即 status 直接等于「正在审批第几步」，不做百分比换算。
- **冻结后再变更**：当前 status=100（或 -100）时，发起变更 → **INSERT 新版本行**（version=max+1、status=0 草稿、
  复制当前数据 + 应用提案）→ 新版本成为当前 → 提交审批 → 节点推进 → 100。旧冻结版本转为历史。
- **驳回/撤回**：当前在途版本 status 置 **-100**（取消，冻结，保留审计）；当前版本回退到上一未取消版本；
  `sys_change_patch` 置 REJECTED。
- **审批节点状态与 workflow 同步**：workflow 引擎在 start/各节点 handle/终审/驳回时回写当前版本行 status
  （与 instance.macro_status 1/99/-99 对应推进）。

> 说明：`orders.status` 现统一为**数值生命周期状态**（取代原 VARCHAR 业务串 PENDING/CONFIRMED）；
> 前端 DynamicTable 需为 status 增加值→文案映射（0 草稿 / 审批中 / 100 审批完结 / -100 取消）。

## 5. 配置库 sys_document_version 调整

去掉 `snapshot`（版本数据已在业务行），保留为版本登记表：

```sql
CREATE TABLE IF NOT EXISTS sys_document_version (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    module_id        VARCHAR(50)  NOT NULL,
    target_entity    VARCHAR(100) NOT NULL,
    target_record_id VARCHAR(100) NOT NULL,   -- = logical_id
    version_no       INTEGER      NOT NULL,
    business_no      VARCHAR(50),             -- 产生该版本的审批流 (RESTORE 可空)
    patch_id         INTEGER,                 -- 关联 sys_change_patch
    change_summary   TEXT,
    source           VARCHAR(20) DEFAULT 'APPROVAL',  -- APPROVAL / RESTORE
    operator         VARCHAR(64),
    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(target_entity, target_record_id, version_no)
);
```

版本详情 = 登记元数据 + 按 `(logical_id, version_no)` 走引擎查询业务行（脱敏后的完整单据 DTO）。
审批人查看「提案全貌」= 按当前在途版本 `(logical_id, version)` 查询，同样走引擎脱敏 + DynamicForm 渲染。

## 6. 身份与引用语义

- **对外 record id = `logical_id`**：引擎查询响应主表行将 `id` remap 为 `logical_id`（前端/审批继续用 `id` 字段，无感）。
- 审批 `target_record_id`、前端编辑/删除、版本 API 路径参数全部用 `logical_id`。
- 物理 id 仅在引擎内部用于定位版本行与子表外键。

## 7. 引擎行为调整（实施阶段，先列契约）

| 操作 | 行为 |
|---|---|
| 列表查询 | 主表注入「当前版本」谓词（§4），历史/取消版本不出现 |
| 详情查询 `id`(=logical_id) | `WHERE logical_id=? AND status<>-100 ORDER BY version DESC LIMIT 1`；`?version=N` 可查任意版本（含历史/在途，供审批人看提案）；子表/中间表按该物理 id 级联 |
| 直接保存（非审批） | 仅当当前版本 `status=0`（草稿）时允许**原地更新**；`status∈(0,100)`/100/-100 一律拒绝（须走变更审批） |
| 发起变更（当前已冻结 100/-100） | 校验无在途审批 → 复制当前主表+明细+标签 → 新版本行（version=max+1、status=0、应用提案）→ 成为当前；写 sys_change_patch；提交审批 |
| 提交审批 / 节点推进 | 当前版本行 status：0 → (0,100) 起始值；每节点通过按进度推进；与 workflow instance 同步 |
| 审批通过（终审） | 当前版本行 status → **100**（冻结）；登记 sys_document_version；patch 置 APPLIED；历史版本零改动 |
| 驳回/撤回 | 当前在途版本 status → **-100**（取消）；当前回退上一未取消版本；patch 置 REJECTED |
| 还原历史版本 | 复制目标版本主表+明细+标签 → 新版本（version=max+1、status=100、source=RESTORE），不破坏版本链 |
| 删除单据 | 按 logical_id 删除**全部版本**的主表行及其明细/标签行 |
| order_no 查重 | 创建/生成新版本前对**当前版本行**校验单号唯一 |

## 8. 存量库迁移（SQLite 需重建表以改约束/类型）

SQLite 无法用 ALTER 删除内联 UNIQUE 或改列类型，`orders` 需重建：

1. **orders 重建**：
   - 建 `orders_new`（§4 目标 schema，status INTEGER，无内联 UNIQUE）。
   - 回填复制：`INSERT INTO orders_new (id, logical_id, version, order_no, customer_id, amount, status, remark, ...)
     SELECT id, id, 1, order_no, customer_id, amount, 0, remark, ... FROM orders;`
     （存量单据 status 统一置 **0 草稿**，保留可编辑性；原 VARCHAR 业务串不再使用）。
   - `DROP TABLE orders; ALTER TABLE orders_new RENAME TO orders;`
   - 创建 §4 的版本唯一索引、单在途部分唯一索引与既有查询索引。
2. **order_items / order_tags**：无需改动（order_id 仍指向原物理 id = 首版物理 id = logical_id）。
3. **sys_document_version 重建（r5：不物化）**：检测到 legacy `snapshot` 列即 **drop 重建**为元数据登记表
   （§5）；既有 JSON 版本**不物化**（用户定案：无需考虑存量 JSON，版本数据全新重建）。
4. 迁移幂等：以「orders 是否已有 logical_id 列」判定是否已迁移。
5. **种子与前端**：init_business.sql 种子 status 改数值（0 或 100）；前端 status 列增加值→文案映射；
   既有直接编辑类回归用例需适配「仅 status=0 可编辑」语义。

## 9. 复用与扩展收益

- **脱敏自动生效**：版本查询走引擎 → 列级权限按角色脱敏（修复当前快照越权可见问题）。
- **渲染零新增**：版本详情与在途提案均返回与正常查询一致的嵌套 DTO → 前端直接用 `DynamicTable`/`DynamicForm`，
  可删除手写的快照弹窗表格。
- **SQL 可对比**：版本差异、提案 vs 上一版差异可用 SQL/引擎查询直接计算，无需解析 JSON。
- **schema 演进一致**：业务表加列自动适用于所有版本（同表），无 JSON 结构漂移。
- **审计友好**：历史版本不可变；取消版本以 -100 保留；提案审计在 sys_change_patch。
- **扩展性**：新增模块只需其主表带 `logical_id` / `version` 两列 + 数值 status + 两个索引，子表照旧。

## 10. 风险与注意

- 业务表行数随版本增长（版本化的固有成本）；业务列表/详情必须经引擎「当前版本」谓词，裸 SQL 直查 `orders` 会混入历史/取消行。
- `order_no` 唯一性改为「当前版本唯一」且由引擎写入校验保证（DB 层可选触发器兜底）。
- 物理 id 变化：所有对外引用须切到 logical_id（引擎 remap 后前端无感，但审批/版本 API 需核对）。
- status 语义变更（VARCHAR→INTEGER 生命周期）：前端展示映射、workflow 回写、既有回归用例需同步适配。
- 冻结/在途锁定语义：需在引擎写入路径与前端按钮态共同落实（100/-100 禁改、(0,100) 禁重复发起）。
- 迁移涉及表重建，需在事务/备份保护下进行；演示库可全新重建规避。

---

**三点定案（已确认）**：① 模型 Y（子表不改 schema）；② 存量 JSON 不物化、全新重建；
③ status = 审批步骤序号（固定值），终审 100。生命周期复用 orders.status（0/(0,100)/100/-100，100 与 -100 冻结）。

## 11. 实施落地与验证（r5）

**后端（lumina-server）**
- `sql/init_business.sql`：orders 版本化 DDL + 3 索引 + 种子 (logical_id,version,status)=(1,1,0)/(2,2,0)/(3,3,0)；子表不动。
- `sql/init_config.sql`：field_meta 5=status(NUMBER)、24=logical_id、25=version；editor 对 5/24/25 perm=4（只读）；sys_document_version 无 snapshot。
- `engine.service.ts`：`isVersioned` / `resolveVersionRow`（显式 version 可看 -100；缺省取 status<>-100 的最大 version）/ `applyCurrentVersionFilter`；
  detail/list 对外 `id=logical_id`、子表按物理 id；save 门禁（仅当前 status=0 可直存，否则 400）、系统列跳过、order_no 当前版本查重、新增回填 logical_id；delete 按 logical_id 删全版本。
- `document-version.service.ts`：`beginChange`（INSERT 建 v1 / UPDATE 草稿原地 / UPDATE 冻结复制→max+1）、`advanceStatus`、`finalizeChange`(99→100+登记+patch APPLIED)、
  `cancelChange`(→-100+patch REJECTED)、`listVersions`(+isCurrent)、`getVersion`(引擎脱敏)、`restoreVersion`(复制→新版本 status=100 source=RESTORE，在途拒绝)。
  `copyVersionRow` **事务化 + junction 去重**（subTables 遍历跳过 relations.junctionTable，避免 order_tags 双重复制 UNIQUE 冲突）。
- `workflow.service.ts`：发起守卫（0<status<100 拒绝重复发起）；start commit 后 `beginChange(businessNo,1)`；handleTask commit 后 `syncVersionLifecycle`
  （macro 99→finalize / -99→cancel / 1→advanceStatus(getActiveStepIndex)）。**引擎调用一律在 config 事务 commit 之后**（避免单连接池死锁）。
- `database.service.ts`：`ensureChangeVersionTables`（legacy snapshot→drop 重建）+ `ensureOrderVersioning`（orders_new 重建回填 + 索引 + config 元数据/权限补齐；幂等以 orders.logical_id 判定）。

**前端（lumina-vue）**
- `DynamicTable.vue`：隐藏 logical_id/version 列；status 数值→文案徽章（0 草稿 / 审批中·步骤N / 审批完结 / 取消），含 status=0 正确渲染。
- `DynamicForm.vue`：版本化主表系统/生命周期列不录入不提交；按当前 status 门禁（0 可直存；冻结禁直存、提示走变更审批；在途禁编辑/重复发起）；
  新增 `readonly` + `version` props，版本详情**复用本表单只读渲染**（引擎按 version 查询并脱敏）。
- `VersionHistory.vue`：删除手写快照表，改用 `DynamicForm`（readonly+version）；用服务端 `isCurrent` 标记；还原生成新版本。
- `api/version.js`：getVersion 传 `X-Role` 按角色脱敏。

**验证**：双端 `npm run build` exit 0；全生命周期探针 **32/32**（草稿直存→发起 status=1→节点过 status=2→终审 100 冻结→
冻结再变更 v2→版本列表/脱敏详情(viewer remark='***')→restore v1→v3(RESTORE)→驳回 v4=-100 当前回退 v3）；
既有回归 **E2E 10 + P0 24 + P1 14 + P2 27 全过**；legacy orders 迁移升级验证通过；交付态 DB 全新初始化（3 草稿、6 用户/6 角色）。

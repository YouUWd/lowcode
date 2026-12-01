# 单据版本化 · 业务表调整方案（路线 A：业务表冗余版本行，业务库自包含）

> 状态：**已实施并验证**（r6 定稿，前后端改造完成，全量回归通过，见 §11）
> 决策：引入跨版本不变的**逻辑 id** + 从 1 递增的 **version**；版本即真实业务行，全链路复用引擎查询/脱敏/渲染。
> 修订 r2：移除 `is_current` —— 当前版本可由 version + 状态推导（§4.1）。
> 修订 r4：复用现有 `orders.status` 承载生命周期（不新增 doc_status）。
> 修订 r5：子表模型 Y（不改 schema）；存量 JSON 不物化；status 取审批步骤序号。
> **修订 r6（本次定稿，三点）**：
>   ① **归档值对齐 workflow 宏状态**：`99` 审批完结 / `-99` 取消（取代 100/-100）；`0 草稿 / (0,99) 审批步骤 / 99 / -99`。
>   ② **变更明细 + 版本元数据下沉业务库**：新表 `sys_document_change`（业务库）合并并**移除**配置库 `sys_change_patch` + `sys_document_version`，业务库自包含。
>   ③ **归档即冻结**：`status=99/-99` 即「归档」，归档后禁改；**草稿(0)首次提交原地进入审批**（不产生冗余版本），**仅冻结单据再变更才复制新版本行**，老行归档为历史。

---

## 1. 设计原则

- **版本即记录**：每个版本是业务表里一组真实行，而非 JSON blob。版本数据直接走 `executeQueryPayload`
  （列级脱敏、JOIN、子表级联）与 `DynamicTable`/`DynamicForm` 渲染，并可 SQL 对比。
- **逻辑 id 不变**：`logical_id` 是单据对外稳定标识（审批 `target_record_id`、前端 recordId 都用它）；
  物理 `id` 是每版本行的自增主键，随版本变化。首版 `logical_id = id`。
- **状态驱动生命周期**：复用 `orders.status`（数值）表达审批进度与可编辑性；**当前版本** = 同 logical_id 下
  未取消（`status <> -99`）的最新 version 行。无需 `is_current`、无需新增状态列。
- **归档不可变**：`status=99`（审批完结）与 `-99`（取消）即「归档」，归档行永不改数据；
  审批只推进**当前版本行**的 status；冻结后再变更才 INSERT 新版本行，老行归档为历史。
- **业务库自包含（r6）**：变更明细（baseline + field-level patch）与版本元数据（出处/操作人/来源）都在业务库
  `sys_document_change`，与版本行同库，可在**同一业务事务**内原子落库；配置库只留审批流本身。
- **最小改动**：只改主表 `orders`（加 `logical_id` / `version` + `status` 数值语义）；
  子表 `order_items`、中间表 `order_tags` **不改 schema**（外键指向版本专属物理 id，天然分区，§3）。
- **共享字典不版本化**：`tags`、`customer_profiles` 跨单据共享，不参与版本化。

## 2. 表级调整总览

| 表 | 库 | 角色 | 调整 |
|---|---|---|---|
| `orders` | 业务 | MAIN | 加 `logical_id`/`version`；`status` INTEGER 生命周期（0/(0,99)/99/-99）；去 `order_no` 内联 UNIQUE；版本唯一索引 + 单在途部分唯一索引 |
| `order_items` | 业务 | SUB 1:N | **不改 schema**（`order_id` 指版本专属物理 id） |
| `order_tags` | 业务 | N:M junction | **不改 schema**（`UNIQUE(order_id,tag_id)` 按版本成立） |
| `sys_document_change` | **业务** | 变更记录 | **新增（r6）**：合并变更明细 + 版本元数据，每条对应一个版本行 |
| `tags` / `customer_profiles` | 业务 | 字典/参考 | 不变（共享） |
| ~~`sys_change_patch`~~ | ~~配置~~ | — | **移除（r6）**，并入业务库 `sys_document_change` |
| ~~`sys_document_version`~~ | ~~配置~~ | — | **移除（r6）**，并入业务库 `sys_document_change` |

## 3. 为什么子表/中间表无需加 version

关键在于**外键指向物理 id**：`order_items.order_id` / `order_tags.order_id` 指向 `orders.id`（版本专属物理 id）。
每生成新版本 → 插入新 `orders` 行（新物理 id）→ 该版本明细/标签复制并指向新物理 id。
于是「某版本的明细」= `WHERE order_id = <该版本物理 id>`，**引擎现有子表查询原样复用**，无需 version 过滤。
`order_tags` 的 `UNIQUE(order_id, tag_id)` 因 order_id 已按版本区分，跨版本不冲突。

> 模型 Y（本方案）：子表不改 schema、改动最小、复用最多。否决模型 X（子表显式 version + order_id 指 logical_id）。

## 4. orders 目标 DDL

```sql
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER       PRIMARY KEY AUTOINCREMENT,  -- 物理行 id (每版本一个)
    logical_id  INTEGER       NOT NULL,                   -- 单据逻辑 id (跨版本不变, 首版=id)
    version     INTEGER       NOT NULL DEFAULT 1,         -- 版本号, 从 1 递增
    order_no    VARCHAR(64)   NOT NULL,                   -- 去掉内联 UNIQUE (历史版本可重复单号)
    customer_id INTEGER,
    amount      DECIMAL(12,2) DEFAULT 0,
    status      INTEGER       NOT NULL DEFAULT 0,         -- 生命周期: 0 草稿 / (0,99) 审批步骤 / 99 完结 / -99 取消
    remark      VARCHAR(512),
    created_at  DATETIME      DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME      DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_logical_version ON orders(logical_id, version);
-- 同一单据至多一个「审批在途」版本 (0 < status < 99)
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_one_in_approval ON orders(logical_id) WHERE status > 0 AND status < 99;
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status   ON orders(status);
```

「当前版本」谓词（引擎统一封装，注入所有业务列表/详情查询）：

```sql
WHERE status <> -99
  AND version = (SELECT MAX(o2.version) FROM orders o2
                 WHERE o2.logical_id = orders.logical_id AND o2.status <> -99)
```

`order_no` 唯一性（仅当前版本）：由**引擎写入路径校验**（单连接池串行无竞态）。

### 4.1 为什么不需要 is_current

当前版本由 `version + status` 推导：未取消（`status <> -99`）的最新 version 行即当前。
「唯一在途审批」由部分唯一索引 `ux_orders_one_in_approval` 直接保证。历史行零改动，审批仅推进当前行 status。

### 4.2 单据生命周期状态机（r6，复用 orders.status，归档值对齐 workflow）

| status | 含义 | 可编辑性 |
|---|---|---|
| `0` | 草稿 | **可直接原地保存**；可提交审批 |
| `(0, 99)` | 审批节点进行中（值=当前步骤序号） | **锁定**：禁直接编辑、禁重复发起 |
| `99` | 审批完结（**归档**） | **冻结禁改**；再变更须生成新版本 |
| `-99` | 取消（**归档**） | **冻结禁改**（终态） |

```
   提交审批          逐节点推进           终审通过
0 ─────────▶ (0,99) ─────────▶ (0,99) ─────────▶ 99 (归档冻结)
草稿            审批节点状态                        │
  ▲                                               │ 再次变更: 复制新版本行
  │              驳回/撤回 → -99 (取消归档)         ▼
  └──────────────────────────────────────  新版本 → 审批 → 99
```

- **当前版本**：同 logical_id 下 `status <> -99` 的最新 version 行。
- **审批进度编码（固定值=步骤序号）**：发起置 **1**；每通过一个节点，status = 当前待办节点在审批链中的序号；终审 → **99**。
- **草稿首次提交（r6 确认）**：`status=0` 草稿提交审批 → **原地**应用提案并进入审批（不产生冗余版本）。
- **冻结后再变更（r6 确认）**：当前 `status=99/-99`（归档）时发起变更 → **复制当前主表+明细+标签 → 新版本行**
  （version=max+1、status=1、应用提案）→ 新版本成为当前 → 审批 → 99。**老归档行保留为历史**。
- **驳回/撤回**：当前在途版本 status 置 **-99**（取消归档）；当前回退上一未取消版本；变更记录置 REJECTED。
- **与 workflow 同步**：start/各节点 handle/终审/驳回时回写当前版本行 status（对应 instance.macro_status 1/99/-99）。

> 前端 DynamicTable/DynamicForm/VersionHistory 为 status 增加值→文案映射（0 草稿 / 审批中·步骤N / 99 审批完结 / -99 取消）。

## 5. 业务库 sys_document_change（r6：合并变更明细 + 版本元数据）

```sql
CREATE TABLE IF NOT EXISTS sys_document_change (
    id             INTEGER       PRIMARY KEY AUTOINCREMENT,
    module_id      VARCHAR(50)   NOT NULL,
    target_entity  VARCHAR(100)  NOT NULL,
    logical_id     INTEGER       NOT NULL,           -- 单据逻辑 id
    version_no     INTEGER       NOT NULL,           -- 该变更对应的版本号
    business_no    VARCHAR(50),                      -- 审批流 (还原可空)
    baseline       TEXT,                             -- 变更前主表快照 JSON
    patch          TEXT,                             -- field-level delta [{field,label,before,after}]
    change_summary TEXT,                             -- 人类可读摘要
    status         VARCHAR(20)   NOT NULL DEFAULT 'PENDING',  -- PENDING / APPLIED / REJECTED
    source         VARCHAR(20)   NOT NULL DEFAULT 'APPROVAL', -- APPROVAL / RESTORE
    operator       VARCHAR(64),
    created_at     DATETIME      DEFAULT CURRENT_TIMESTAMP,
    applied_at     DATETIME,
    UNIQUE(target_entity, logical_id, version_no)
);
CREATE INDEX IF NOT EXISTS idx_doc_change_logical ON sys_document_change(target_entity, logical_id);
CREATE INDEX IF NOT EXISTS idx_doc_change_business ON sys_document_change(business_no);
```

- **写入时机**：发起变更（beginChange）写 PENDING；终审通过 APPLIED；驳回 REJECTED；还原 RESTORE 直接 APPLIED。
- **版本列表** = 业务表全部版本行（orders）+ 本表元数据（摘要/出处/操作人）+ 当前版本标记。
- **版本详情** = 按 `(logical_id, version_no)` 走引擎查询业务行（脱敏完整单据 DTO）+ 本表 patch。
- **审批对比** = 本表 baseline + patch 重建 proposed，交引擎按角色脱敏 + 漂移检测。
- **原子性**：版本行复制 + 变更记录写入在**同一业务事务**（同库），不再跨配置/业务两库。

> 为什么合并下沉：变更明细与版本行同库才能原子落库；业务库自包含便于扩展与审计；配置库只留审批流。
> 版本数据本体仍在 orders 版本行，本表仅「变更明细 + 版本元数据」，不存全量 snapshot。

## 6. 身份与引用语义

- **对外 record id = `logical_id`**：引擎查询响应主表行将 `id` remap 为 `logical_id`（前端/审批无感）。
- 审批 `target_record_id`、前端编辑/删除、版本 API 路径参数全部用 `logical_id`。
- 物理 id 仅引擎内部用于定位版本行与子表外键。

## 7. 引擎行为契约

| 操作 | 行为 |
|---|---|
| 列表查询 | 主表注入「当前版本」谓词（§4），历史/取消版本不出现 |
| 详情查询 `id`(=logical_id) | `WHERE logical_id=? AND status<>-99 ORDER BY version DESC LIMIT 1`；`?version=N` 可查任意版本（含历史/在途/取消）；子表按该物理 id 级联 |
| 直接保存（非审批） | 仅当前 `status=0`（草稿）允许原地更新；`(0,99)`/99/-99 一律拒绝（须走变更审批） |
| 发起变更（当前已归档 99/-99） | 校验无在途 → 复制当前主表+明细+标签 → 新版本行（version=max+1、status=1、应用提案）→ 成为当前；写 sys_document_change(PENDING) |
| 发起变更（当前草稿 0） | 原地应用提案、status→1；写 sys_document_change(PENDING)（不产生新版本） |
| 提交审批 / 节点推进 | 当前版本行 status：0→1；每节点通过推进到步骤序号；与 workflow instance 同步 |
| 审批通过（终审） | 当前版本行 status → **99**（归档）；变更记录 APPLIED；历史版本零改动 |
| 驳回/撤回 | 当前在途版本 status → **-99**（取消归档）；当前回退上一未取消版本；变更记录 REJECTED |
| 还原历史版本 | 复制目标版本主表+明细+标签 → 新版本（version=max+1、status=99、source=RESTORE、变更记录 APPLIED），不破坏版本链 |
| 删除单据 | 按 logical_id 删除全部版本的主表行及明细/标签 |
| order_no 查重 | 创建/生成新版本前对当前版本行校验单号唯一 |

## 8. 存量库迁移（SQLite 需重建表以改约束/类型）

1. **orders 重建**（仅当缺 logical_id）：建 `orders_new`（§4 schema），回填 `logical_id=id, version=1, status=0`，
   `DROP orders; RENAME orders_new TO orders;` 建 §4 索引。
2. **归档值对齐（r6，幂等）**：`UPDATE orders SET status=99 WHERE status=100; UPDATE ... status=-99 WHERE status=-100;`
   重建 `ux_orders_one_in_approval`（`status>0 AND status<99`）。
3. **变更记录下沉（r6）**：drop 配置库 `sys_change_patch` / `sys_document_version`（用户约定不保留存量 JSON）；
   业务库建 `sys_document_change`（§5）。
4. **order_items / order_tags**：无需改动。
5. **迁移幂等**：orders 以 logical_id 列判定；归档值 UPDATE / 索引重建 / 建表均幂等。
6. **种子与前端**：种子 status=0 草稿；前端 status 值→文案映射（99/-99）。

## 9. 复用与扩展收益

- **脱敏自动生效**：版本查询走引擎 → 列级权限按角色脱敏。
- **渲染零新增**：版本详情/在途提案返回与正常查询一致的嵌套 DTO → 前端复用 `DynamicTable`/`DynamicForm`。
- **SQL 可对比**：版本差异、提案 vs 上一版差异用 SQL/引擎直接计算。
- **业务库自包含（r6）**：变更明细 + 版本行同库原子落库；跨模块版本审计统一查 `sys_document_change`。
- **schema 演进一致**：业务表加列自动适用所有版本（同表）。
- **审计友好**：历史版本不可变；取消版本以 -99 保留；变更明细在 sys_document_change。
- **扩展性**：新模块主表带 `logical_id`/`version` + 数值 status + 两索引，子表照旧，变更记录复用同一张表。

## 10. 风险与注意

- 业务表行数随版本增长；业务列表/详情必须经引擎「当前版本」谓词，裸 SQL 直查会混入历史/取消行。
- `order_no` 唯一性改为「当前版本唯一」，由引擎写入校验保证。
- 物理 id 变化：对外引用切到 logical_id（引擎 remap 后前端无感）。
- status 语义（VARCHAR→INTEGER 生命周期，归档 99/-99）：前端映射、workflow 回写、回归用例同步适配。
- 冻结/在途锁定：引擎写入路径 + 前端按钮态共同落实（99/-99 禁改、(0,99) 禁重复发起）。
- 迁移涉及表重建，需事务/备份保护；演示库可全新重建规避。

---

## 11. 实施落地与验证（r6）

**后端（lumina-server）**
- `sql/init_business.sql`：orders 版本化 DDL + 3 索引（单在途 `<99`）+ 种子 (1,1,0)/(2,2,0)/(3,3,0)；**新增 sys_document_change**；子表不动。
- `sql/init_config.sql`：field_meta 5=status(NUMBER)、24=logical_id、25=version；editor 对 5/24/25 perm=4；**移除 sys_change_patch / sys_document_version**。
- `engine.service.ts`：`resolveVersionRow`/`applyCurrentVersionFilter`/order_no 查重 谓词 `status<>-99`；save 仅草稿可直存；对外 id=logical_id。
- `document-version.service.ts`：变更记录全部走业务库 `sys_document_change`；`beginChange`（INSERT 建 v1 / 草稿原地 / 冻结复制→max+1，版本行+变更记录**同一业务事务**）、
  `advanceStatus`、`finalizeChange`(→99+APPLIED)、`cancelChange`(→-99+REJECTED)、`listVersions`(业务行+变更元数据+isCurrent)、
  `getVersion`(引擎脱敏+patch)、`restoreVersion`(复制→status=99 RESTORE)、`getChangeSet`(业务变更记录+引擎脱敏)。
  `copyVersionRow`/`applyProposal` 接受调用方事务；junction 去重（subTables 跳过 relations.junctionTable）。
- `workflow.service.ts`：发起守卫（0<status<99 拒重复发起）；start commit 后 `beginChange(businessNo,1)`；handleTask commit 后 `syncVersionLifecycle`
  （macro 99→finalize / -99→cancel / 1→advanceStatus）。引擎调用一律在 config 事务 commit 之后。
- `database.service.ts`：`ensureChangeVersionTables`（drop 配置库两旧表 + 建业务库 sys_document_change）；
  `ensureOrderVersioning`（orders 重建回填 + 归档值 100→99/-100→-99 幂等 + 单在途索引 `<99` + 元数据/权限补齐）。

**前端（lumina-vue）**
- `DynamicTable.vue`：隐藏 logical_id/version 列；status 数值→文案徽章（0 草稿 / 审批中·步骤N / 99 审批完结 / -99 取消）。
- `DynamicForm.vue`：版本系统/生命周期列不录入不提交；按 status 门禁（0 可直存；归档禁直存提示走变更；在途锁定）；`readonly`+`version` props 供版本详情复用。
- `VersionHistory.vue`：版本列表含全部版本行 + 生命周期状态徽章 + 来源（还原）；仅非当前且已定稿（0/99）版本可还原；详情复用 DynamicForm 只读渲染。
- `api/version.js`：getVersion 传 `X-Role` 按角色脱敏。

**验证（全部通过）**
- 双端 `npm run build` exit 0。
- 全生命周期探针 **32/32**：草稿直存→发起 status=1→节点过 status=2→终审 **99** 归档→冻结再变更 v2→
  版本列表/脱敏详情(viewer remark='***')→restore v1→v3(RESTORE)→驳回 v4=**-99** 当前回退 v3。
- 变更对比探针 **6/6**：getChangeSet 从业务库 sys_document_change 读取，amount 1500→8888.88、remark 变更、viewer 脱敏。
- 既有回归 **E2E 10 + P0 24 + P1 14 + P2 27 全过**。
- 存量迁移验证：配置库两旧表移除、业务库 sys_document_change 建立、orders 归档值 100→99、单在途索引重建 `<99`。
- 交付态 DB 全新初始化（3 草稿、0 审批实例、0 变更记录、6 用户/6 角色）。

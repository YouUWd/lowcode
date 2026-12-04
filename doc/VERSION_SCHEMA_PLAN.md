# 单据版本化 · 业务表调整方案（路线 A：业务表冗余版本行，业务库自包含）

> 状态：**已实施并验证**（r32：按用户确认移除运行时「历史初始值」自动补记机制，正常新增单据自带完整创建日志；种子脚本 `init_business.sql` 与存量种子单据补齐初始创建 `data_change_log`，见 §5.1 / §12）
> 决策：引入跨版本不变的**逻辑 id** + 从 1 递增的 **version**；版本即真实业务行，全链路复用引擎查询/脱敏/渲染。
> 修订 r2：移除 `is_current` —— 当前版本可由 version + 状态推导（§4.1）。
> 修订 r4：复用现有 `orders.status` 承载生命周期（不新增 doc_status）。
> 修订 r5：子表模型 Y（不改 schema）；存量 JSON 不物化；status 取审批步骤序号。
> 修订 r6：归档值对齐 workflow 宏状态（99/-99）；归档即冻结；草稿首次提交原地进入审批，冻结后再变更才复制新版本行。
> **修订 r7（本次定稿，三点）**：
>   ① **`data_change_log` 为唯一字段级审计表**（用户提供 DDL，SQLite 适配落业务库）：**替换并移除** `sys_document_change`；
>      版本历史/审批对比改由 **orders 版本行 + data_change_log** 推导（审批对比用实例 baseline+payload）。
>   ② **status 变迁入日志 + 汇总查询 API**：`field_name='status'`、`source='approval'`、`label='节点名-通过/驳回'`；
>      提供按单据的字段级日志与 status 汇总查询接口。
>   ③ **身份映射注册表数值 ID**：`operator_id=sys_user.id`、`role_id=role.id`；`mock_user_id` 仅模拟他人时填（当前恒 null）。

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
- **字段级审计（r7）**：唯一审计表 `data_change_log`（业务库）——每变更字段一行、**只存变更后值** `new_value`；
  覆盖主表/子表/中间表/status/删除；同一次动作的多行共享 `source / ref_id / label` 与操作人身份。
- **最小改动**：只改主表 `orders`（加 `logical_id` / `version` + `status` 数值语义）；
  子表 `order_items`、中间表 `order_tags` **不改 schema**（外键指向版本专属物理 id，天然分区，§3）。
- **共享字典不版本化**：`tags`、`customer_profiles` 跨单据共享，不参与版本化。

## 2. 表级调整总览

| 表 | 库 | 角色 | 调整 |
|---|---|---|---|
| `orders` | 业务 | MAIN | 加 `logical_id`/`version`；`status` INTEGER 生命周期（0/(0,99)/99/-99）；去 `order_no` 内联 UNIQUE；版本唯一索引 + 单在途部分唯一索引 |
| `order_items` | 业务 | SUB 1:N | **不改 schema**（`order_id` 指版本专属物理 id） |
| `order_tags` | 业务 | N:M junction | **不改 schema**（`UNIQUE(order_id,tag_id)` 按版本成立） |
| `data_change_log` | **业务** | 字段级审计 | **新增（r7）**：唯一审计表，每变更字段一行，只存 new_value |
| `tags` / `customer_profiles` | 业务 | 字典/参考 | 不变（共享） |
| ~~`sys_document_change`~~ | ~~业务~~ | — | **移除（r7）**，由 `data_change_log` 统一字段级审计 |
| ~~`sys_change_patch`~~ | ~~配置~~ | — | **移除（r6）** |
| ~~`sys_document_version`~~ | ~~配置~~ | — | **移除（r6）** |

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
- **驳回/撤回**：当前在途版本 status 置 **-99**（取消归档）；当前回退上一未取消版本。
- **与 workflow 同步**：start/各节点 handle/终审/驳回时回写当前版本行 status（对应 instance.macro_status 1/99/-99），
  每次 status 变迁写入 `data_change_log`（r7，§5.2）。

> 前端 DynamicTable/DynamicForm/VersionHistory 为 status 增加值→文案映射（0 草稿 / 审批中·步骤N / 99 审批完结 / -99 取消）。

### 4.3 冻结单据「变更」入口（前端 r8）

已归档冻结（`status=99/-99`）的单据从列表进入编辑视图后，**默认只读锁定**，表单底部提供「变更」按钮，
复刻当前版本数据进入可编辑的变更副本，保存后生成新单据（新版本）。完全复用 §4.2 / §7 的 frozen_only 语义，无新增后端入口。

| 阶段 | 表单状态 | 可用动作 |
|---|---|---|
| 进入冻结单据 | `formLocked=true`：全字段禁用、子表/标签不可增删 | **关闭** / **变更**（仅写权角色可用） |
| 点击「变更」 | `changeMode=true`：以当前版本数据为副本解锁编辑 | **取消变更**（丢弃副本回到只读） / **保存草稿** / **提交审批**（r28 拆分） |
| 保存草稿（r28） | 完整单据提案 → `POST /api/document/:moduleId/:recordId/change-draft` → 复制新版本行 `status=0` 后走引擎标准保存 | 表单重挂载加载新草稿版本，退出变更模式；**不发起审批**，可继续编辑或再提交 |
| 提交审批 | 完整单据提案 → `workflow/start`（`actionType=UPDATE`）→ `beginChange` 复制新版本行 `status=1` | 表单重挂载加载新在途版本，退出变更模式 |

- **复刻数据源**：表单已加载的当前版本完整 DTO（主表 + 子表明细 + 多对多标签），点击「变更」仅解锁编辑、不重新拉取，
  保证副本与当前版本逐字段一致。
- **完整单据提案**：`submitApproval` 携带主表业务字段 + `editableSubTables` 明细 + `relations` 标签（flat 载荷），
  后端 `applyProposal` 对子表/中间表整删整插 → 副本上的明细/标签编辑随提案一并提交，**保存不丢字段**。
- **生成新单据**：保存走 `workflow/start`（`actionType=UPDATE`）→ `beginChange` 对冻结当前行复制 `version=max+1`、
  `status=1` 并应用提案 → 新版本成为当前 → 审批 → 99。**老归档行（含其明细/标签）保持不变**。
- **门禁**：`isFrozen = isVersioned && isEditMode && status∈{99,-99}`；`formLocked = readonly || (isFrozen && !changeMode)`。
  纯只读角色（无可写字段）「变更」按钮禁用；审批在途（`0<status<99`）不显示「变更」，沿用「审批在途」锁定提示。
- **取消变更**：`cancelChange` 重新加载当前版本详情，丢弃副本上的全部编辑，回到冻结只读视图。

### 4.4 单据状态显示规范化（r9，参考 Order 审批链设计）

**状态值不变**（仍 `0` / 步骤序号 / `99` / `-99`，与 workflow `macro_status` 及审批链节点位置对齐）；
规范化只作用于**显示层**：在途状态不再显示通用的「审批中·步骤N」，而是按**审批链节点名**渲染。

| status | 规范文案 | 说明 |
|---|---|---|
| `0` | 草稿 | 可直接原地保存 |
| `1` | **订单主管审批中** | 审批链第 1 个节点（Order 演示链） |
| `2` | **财务审核中** | 审批链第 2 个节点 |
| `(0,99)` 一般 | `<节点名>中` | 序号 N → 审批链第 N 个节点名；无链配置/超出链长度回退「审批中·步骤N」 |
| `99` | 审批完结 | 归档冻结 |
| `-99` | 取消 | 归档冻结（终态） |

- **唯一来源**：`lumina-vue/src/utils/docStatus.js`（`DOC_STATUS` 常量 + `formatDocStatus` / `docStatusBadgeClass` /
  `docStatusTone` / `chainNodeName`），全前端状态文案与徽章配色统一复用，**消除** `DynamicTable` / `VersionHistory`
  各自重复的 `formatStatus`。徽章含暗色模式。
- **链感知 composable**：`composables/useDocStatus.js` 接收 moduleId，自动经 `store/workflow.js` 的
  `chainConfigState` + `ensureChainNodes`（按模块缓存、并发去重）拉取审批链节点（`GET /workflow/config/:moduleId`
  的有序 `nodes[].name`），返回链感知 `formatStatus` / `badgeClass`。序号 N → `nodes[N-1].name`，与后端
  `getActiveStepIndex`（`orderChainNodes` 同序）一致。
- **统一接入**：列表 `DynamicTable`、版本历史 `VersionHistory`、表单 `DynamicForm`（冻结徽章/横幅、在途提示）
  均走 composable；审批面板 `RecordApprovalPanel` 宏观徽章终态文案对齐（99 审批完结 / -99 取消），在途取
  panorama `status=ACTIVE` 节点名显示「<节点名>中」，配色复用 `docStatusBadgeClass`。
- **缓存刷新**：审批链设计器 `Designer` 发布配置后 `invalidateChainNodes` + `ensureChainNodes(force)`，
  在途节点名即时刷新。非数值业务串（如 PAID）保留原样显示与通用语义徽章映射。

### 4.5 审批中编辑（r10，当前节点审批人可编辑在途表单）

审批在途（`0<status<99`）时，**当前审批节点的相关人员**（工作流身份可办理该节点待办任务）若**有编辑权限**，
可直接编辑在途表单；保存更新审批提案，**不推进节点**，修改后的值**待下一节点审批人确认**。

- **门禁**：`approvalEditable` = 存在在途实例（`macroStatus=1`）且当前工作流身份可办理某个待办任务
  （`composables/useApprovalEdit.js`，办理判定与 `RecordApprovalPanel.canHandle` 一致：管理员放行 + 指派对象精确匹配）。
  表单锁定 `formLocked` 增加「在途且非当前节点可编辑人员」分支——非当前节点人员/只读角色查看在途单据仍为只读。
- **有效角色**：审批中编辑模式下字段权限取**当前工作流角色**（`effectiveRole = approvalEditable ? currentWorkflowRole : activeRole`），
  权限加载/字段可写判定/级联保存/关联候选项/详情查询统一用 `effectiveRole`。数据中心角色与流程角色为独立模拟器。
  **r21 死循环修复**：`watch(effectiveRole)` 改为**仅重载字段权限**（`reloadPermissions`），不再走完整 `loadMetadataAndPermissions`。
  后者会先同步清空 `formData`（`status→null`→`docStatus 0`→`inFlight false`），使 `effectiveRole` 在 `approvalRole` 与 `activeRole` 间翻转、
  反复触发该 watcher，造成「切换到订单编辑员后登记单一直刷新」（审批在途单据 + 非 admin 数据中心角色时 `effectiveRole` 两分支不同才会振荡；admin 两分支同为 admin 故被掩盖）。
- **审计操作人统一为数据中心身份（r22）**：`effectiveRole`/工作流身份只用于**权限校验与审批路由**；**审计/展示操作人**统一取数据中心当前人员 `appState.currentUser`。
  - 保存：前端 `dataEngine.save(..., operator=currentUser)` 发 `X-Operator` 头；后端 `saveModuleRecord(..., auditOperator)` 审计 `operatorCode = auditOperator ?? roleCode`（`X-Role` 仍鉴权）。
  - 提交：`startProcess.submitterId = currentUser`（提交人即数据中心人员）。
  - 审批/审批中编辑：`WorkflowTaskPayload`/`WorkflowProposalPayload` 新增 `operator` 字段（数据中心人员），`sys_approval_log.operator` 与 `applyInFlightEdit.operatorCode` 取 `operator ?? userId`；**鉴权仍用 `userId`（工作流身份）**，`approvalCtx` 读最近日志 operator 自动带入审计。
  - `resolveIdentity` 增强：角色码亦解析为该角色代表人员（`sys_user.role_code`），使任何角色码路径都记录到具体 `operator_id`。
  - 注：审批中心（`workflow/Detail`、`workflow/index`、`RecordApprovalPanel`）仍以工作流身份操作，属另一上下文，未纳入本次统一。
- **审批角色编辑权限**：`order_manager` / `finance_reviewer` 业务字段授予 **读+改+增=7**（系统/生命周期列仍只读 4），
  使功能开箱可用；`database.service.ensureApproverEditPermission` 幂等迁移 + `init_config.sql` 种子同步。
  `order_operator`（经办人）保持只读 4。
- **保存机制（编辑与通过分离）**：`POST /api/workflow/proposal/:businessNo { payload, userId }` →
  `WorkflowService.updateProposal` 鉴权（操作者须为当前待办任务指派对象，否则 **403**）→
  `DocumentVersionService.applyInFlightEdit` 将完整单据提案（主表+明细+标签）应用到**工作版本行** + 字段级审计
  （`source=approval`、`label=节点名-编辑`，**不写 status 日志**因 status 不变）→ 合并更新实例 `payload`（提案）→
  写 `action_type=edit` 流转日志。**不推进节点、不改 status**；审批人随后在审批面板「通过」流转下一节点确认。
- **前端**：`DynamicForm` 在途可编辑态显示「审批编辑」标题/徽章/横幅 + 「保存修改（待下一节点确认）」按钮
  （`saveApprovalEdit` 携带完整单据提案，保存后重载工作版本行 + `refreshTrigger++`，**不离开表单**）；
  `ChangeDiff` 监听 `refreshTrigger` 刷新对比（baseline→更新后 payload，无漂移）；审批面板同步刷新。
- **生命周期不变**：编辑只在在途工作版本行上改值，status 仍由审批推进（§4.2）；终审 99 归档保留全部编辑。

### 4.6 单据审批视图 UI（r11，参考外部对象登记单，纯前端）

数据中心「单据视图」（`views/data/index.vue` record mode）由原「2/3 表单 + 右栏审批面板/版本历史」重构为
**`components/workflow/DocumentView.vue`** 单页审批视图，参考用户提供的登记单截图布局：

- **顶部头部**：返回 + 单据编号（主表 `*_no/*_code/*_number` 字段启发式，回退 `#id`）+ **左上角版本切换器**（`VersionSwitcher.vue`，r13）；
  居中标题（`模块名 + 登记单`）+ 状态徽章；右侧 meta（登记时间 / 当前审批人 / 事由）。
  版本切换器为下拉面板，列出全部版本（`versionApi.listVersions`：版本号 + 状态徽章 + 当前标记 + 变更摘要 + 操作人/时间），
  选中即切换表单显示版本（历史版本只读），查看历史时内容区横幅提供「回到当前版本」快捷按钮。
- **审批节点 stepper**（`ApprovalStepper.vue`）：横向编号节点，数据取 `workflowApi.getPanorama(businessNo).nodes`——
  `PASSED` 绿色✓、`ACTIVE` 琥珀色当前编号、`INVALIDATED` 红色✗、`PENDING` 灰色；节点间连接线随通过态着色。
- **单据内容（原表单样式，不切 tab）**：`DynamicForm` 新增 `embedded` 模式（隐藏自带标题栏/底部动作栏），
  表单主体**沿用原有堆叠样式**——主表字段 → 关联参考 → 各子表明细 → 各 N:M 关联，一次性平铺可滚动填写。
  **编辑性仍由角色字段权限驱动**（`effectiveRole` / `formLocked` / `isFieldWritable` 原逻辑保留，不强制只读）；查看历史版本时 `readonly` 只读。
  > 用户反馈修正：r11 初版曾加「摘要卡 + 带计数分页签」，按用户要求「表单填写用原来的样式，不要切 tab」已移除分页签与摘要卡，恢复原堆叠表单。
- **底部操作栏**（右对齐，sticky）：`[数据保存动作]`（来自 `DynamicForm` 暴露的 `bottomActions`，权限/状态驱动：
  变更 / 保存变更 / 保存修改（待下一节点确认）/ 提交变更审批 / 验证并保存）+ **`[通过]`（绿）/`[驳回]`（红）** + **`[日志]`**。
- **通过/驳回与业务数据变更无关**：仅当当前工作流身份可办理待办任务（`canHandle`，管理员放行 + 指派对象精确匹配）时显示；
  点击调用 `POST /workflow/handle/:businessNo`（`handleTask` PASS/REJECT）——后端 `handlePass/handleReject` **只改任务态 →
  finalize/下一节点 → `syncVersionLifecycle` 改 `orders.status`**，**零业务数据写入**（r11 后端无改动）。办理后重挂载表单 +
  刷新 stepper/版本/日志。数据保存（编辑提案）与通过（推进 status）是**两个独立动作**，延续 r10「编辑与通过分离」语义。
- **日志抽屉**（`DocumentLogDrawer.vue`，底部「日志」按钮开启）：**三分页签——操作流水 / 审批节点 / 节点变动**（r12 三类日志，详见 §4.7）。
  r13 按用户要求**移除「版本历史」页签**，版本浏览/切换改由单据**左上角 `VersionSwitcher`** 承担（见顶部头部）。
- **提交审批**：`DocumentView` 内部处理 `submit-approval`（prompt 事由 → `startProcess` UPDATE → 重挂载表单），
  原 `index.vue` 的 `handleSubmitApproval` 逻辑下沉，列表返回时重挂载取最新数据。（r13 移除版本历史页签后，前端不再提供版本还原入口；后端 restore 接口保留。）
- **附带修复**：`DynamicForm` 审批编辑横幅模板使用 `badgeClass(docStatus)` 但脚本未解构（r10 潜在运行时未定义），
  补 `useDocStatus` 解构 `badgeClass`（移除摘要卡后该修复仍必要，横幅在审批中编辑态渲染）。

### 4.7 日志抽屉的三类日志（r12）

按用户要求，日志抽屉至少包含三类日志，分别由独立组件渲染（均监听 `refreshTrigger` 刷新、按 `X-Role` 脱敏）：

- **① 操作人流水账（`AuditLog.vue`，页签「操作流水」）**：基于 **`data_change_log`** 的字段级流水。
  调 `GET /api/audit/:moduleId/:recordId/log`（裸数组，id 升序）。**r20：以操作人分区**（`operatorId` 优先、其次操作人名、系统兜底），
  分区头为 `操作人 + 变更条数 + 操作次数`。**r22：区内再按「同一次操作」分批**（批次键 = `ref_id + op_time`，同批字段共享 `op_time`）——
  同一次保存/审批的多个字段（含新增）合并到一个批次块，不同时间的变更即便同 `ref_id` 仍分开。
  **r23：批次块头仅显示时间（`Clock + op_time`，流水账风格），不再单列 `source 徽章 + 审批节点动作 label`**（如「审批 / 订单主管审批-编辑」属「审批节点」日志②，不在操作流水①重复列出）。
  批内每条字段变更：`[变更类型徽章] 字段名 [表#行]`，下挂缩进的 **`原值 → 新值` chip**（删除行记 `deleted`，脱敏斜体 `***`）。
  **status 视为普通字段**（同样成行、归到操作人名下，值用规范化文案显示节点名）。即「谁、何时、做了什么动作、把哪些字段从什么改成什么」。
  **r22：操作人统一取数据中心当前身份**（见 §4.6），保存/提交/审批不再混用工作流模拟器身份。
  **r15：每条变更（含 status）标注变更类型——新增/删除/修改**（判定见下方共用工具）。
  **r16：字段行展示原值（before）→新值**（原值由 `annotateChangeTypes` 回放得到；新增原值为 `—`，删除行原值为被删行字段快照）。
  **r17：原值/新值改用高对比 chip**（共用 `BeforeAfter.vue`）——原值玫红底删除线、新值翠绿底加粗。
  **r18：chip 行相对字段行缩进（左侧竖线引导）；去掉「原值/新值」文字标签（箭头已表意）；`null` 显示 `null`、空字符串显示 `""`，二者区分。**
  **r19→r20：空字符串 `""` 不再加删除线**（r19 曾用显式横线修复引号字形靠上导致 `line-through` 看不见的问题；r20 按用户要求直接移除 `""` 的删除线，普通值仍保留 `line-through`）。
- **② 审批节点日志（`ApprovalNodeLog.vue`，页签「审批节点」）**：基于 **`sys_approval_log`**（配置库）。
  新增 `GET /api/workflow/record-log/:moduleId/:recordId`（`WorkflowService.getRecordApprovalLog`）——
  跨该单据**所有流程实例（含历史版本）**汇总节点动作，按 id 升序返回 `{id, businessNo, nodeName, action, operator, comment, time, isSystem, macroStatus}`。
  前端按实例分组渲染时间线，**仅展示正式审批操作 `submit→发起提交 / pass→通过 / reject→驳回`**（含节点名、操作人（名录解析）、意见、系统标记）；
  **r14 按用户要求过滤掉 `edit`（审批中编辑）动作**——审批节点日志只回答「哪些人进行了审批操作」，过程中的编辑明细归「操作流水/节点变动」页签。
  （后端 `record-log` 仍返回含 edit 的完整流水，供「节点变动」做 `ref_id→实例` 映射；过滤仅在前端 `ApprovalNodeLog` 展示层。）
- **③ 审批节点区间变动汇总（`NodeChangeSummary.vue`，页签「审批日志」）**：**当前节点数据 vs 上一节点，修改了哪些字段**。
  前端取 `getLog`（字段级、已脱敏）+ `getRecordLog`（实例/节点边界）+ 模块元数据（字段标签），**回放**字段级日志：
  维护运行值映射（主表按 `main:字段`、子表/中间表按 `表:行:字段`），按 `ref_id→实例`、`label→节点`
  （`submit→发起提交`，`X-编辑/通过/驳回→节点 X`）聚合每个节点的**净变更**（首 before / 末 after，净未变更丢弃）；`save` 参与回放并独立显示为「单据保存记录」，不再合并到提交节点（r42）。
  每节点一张卡片列出 **`[变更类型徽章] 字段：旧值 → 新值`**（脱敏 `***`）+ 节点 status 结果。
  **r15：每条净变更标注变更类型——新增/删除/修改**（按净 before/after 判定）。多版本按实例分段，无法匹配流程的审批记录不猜测归属。
- **版本浏览/切换（r13 移出抽屉）**：原「版本历史」页签按用户要求移除，改由单据**左上角 `VersionSwitcher.vue`** 下拉切换版本
  （列出 `versionApi.listVersions`：版本号/状态/当前标记/变更摘要/操作人/时间；历史版本只读，横幅可「回到当前版本」）。

> 数据源分工：**①③ 源于业务库 `data_change_log`**（字段级 + status），**② 源于配置库 `sys_approval_log`**（流程动作）；
> ③ 的「上一节点值」由回放 `data_change_log` 的运行值推导（只存新值，旧值靠回放重建），脱敏一致性由 `getLog` 已脱敏值保证。

> **变更类型判定（r15，`utils/changeLog.js` 共用）**：`data_change_log` 只存新值，故回放历史值得 `before` 后判定——
> `field_name='deleted'`→**删除**；无历史值（`before==null`）→**新增**；有历史值且变化→**修改**。
> `annotateChangeTypes(entries, rootTable)` 为「操作流水」逐条标注 `before`+`changeType`（运行值键：主表 `main:字段`、子表/中间表 `表:行:字段`）；
> 「节点变动」用 `classifyChange(before, deleted)` 对每节点净变更标注。徽章配色：新增=绿、删除=红、修改=蓝。
> 子表按行 id 语义（**r24**，后端 `logDiff`）：同 id 行仅记变化字段=修改、新 id 行逐字段=新增、移除的 id 行=删除；中间表按链接值语义（新增/移除链接）；主表字段首次置值=新增、后续编辑=修改。
> **r24 修复「订单明细修改总是删除+新增」**：① `applyProposal`（审批中编辑/提交）子表由「删全部+重插」改为**按行 id 原地更新**（仅更新确属本物理父行的 id，新版本行/携带旧版本 id 的项按新增插入），保留行身份；
> ② `logDiff` 子表 diff 由「整行值签名多重集匹配」改为**按行 id 匹配**——改价等只记该字段「修改」，不再整行删除+新增。前端 `annotateChangeTypes` 回放据此自动判为修改。
> **r16：删除行（`deleted`）的 `before` 由运行值重建被删行字段快照 `{字段:值}`**（按 `main:`/`表:行:` 前缀收集并清除运行值），
> 故操作流水可展示「原值 → 已删除」；非删除行 `before` 即上一已知值，操作流水据此显示「原值 → 新值」。

> **原值/新值高对比展示（r17，`BeforeAfter.vue` 共用；r18 调整）**：操作流水与节点变动的每条变更改用独立 chip——
> **原值**玫红底（`bg-rose-100`）+ 删除线、**新值**翠绿底（`bg-emerald-100`）+ 加粗，中间箭头连接；
> **r18：去掉「原值/新值」文字标签（箭头已表意）；chip 行相对字段行缩进（`ml-4 pl-4 border-l-2` 左侧竖线引导）**；
> **空值与空白字符串区分：`null`/`undefined` 显示 `null`（新增原值中性斜体 chip）、空字符串显示 `""`**；删除的新值用玫红 chip 显示「已删除」，脱敏值斜体。
> **r19→r20：空字符串 `""` 不加删除线**（r19 曾因引号字形靠上、`line-through` 落在引号下方而改用显式横线；r20 按用户要求直接移除 `""` 的删除线，
> 仅以玫红 chip 显示 `""`；普通值仍用 `line-through`）。字段名/类型徽章独占一行、chip 缩进另起一行，层级与对比更醒目。
> **r20：操作流水以操作人分区**（`AuditLog.vue` 由按 `ref_id` 批次分组改为按操作人分组），**status 视为普通字段**成行展示并归到操作人名下。

### 4.8 底部动作栏：小尺寸统一 / 保存与提交拆分 / 无弹窗（r28）

按用户反馈「底部按钮太大、风格与其他页面不统一；保存和提交请拆分、尽量不要弹窗」：

**① 统一小尺寸按钮语言**（新增 `utils/ui.js`，单据底部动作栏与表单底部共用）
- `actionClass(variant)`：`px-3 py-1.5 text-xs font-semibold rounded-lg shadow-sm active:scale-95`，图标 `w-3.5`；
  与列表页「新建」、模块配置页等页面的按钮尺寸/圆角/字重一致（原底部为 `px-5~8 py-2.5 text-sm font-bold rounded-xl shadow-md`）。
- variants：`primary`（保存/变更）、`accent`（提交审批，描边主色）、`outline`（日志/关闭）、`ghost`（取消变更）、`success`（通过）、`danger`（驳回）。
- 动作栏容器由 `rounded-2xl shadow-lg px-5 py-3.5` 收为 `rounded-xl shadow-sm px-4 py-2`；审批动作与数据动作之间加细分隔线。

**② 保存与提交审批彻底拆分**（`DynamicForm.bottomActions`）

| 单据状态 | 底部动作 | 语义 |
|---|---|---|
| 新建（无 id） | **保存** | 创建草稿，不发起审批；保存后停留在单据页并切到新 id，「提交审批」随即出现 |
| 草稿 `status=0` | **保存** / **提交审批** | **保存＝只更新表单内容**（落库、原地回读、不重挂载表单、`status` 仍 0、不产生新版本、不建审批实例）；**提交＝让单据进入审批流程**（草稿原地进审批 `status=1` + 建实例，当前编辑随提交一并落库）。底部提示常驻说明该分工（r29） |
| 审批在途 + 当前节点可编辑 | **保存修改** | 更新在途提案，不推进节点 |
| 冻结 `99/-99` | **变更** | 进入变更副本 |
| 变更副本 `changeMode` | **取消变更** / **保存草稿** / **提交审批** | 原「保存变更（生成新版本）」一键合并动作拆成两个 |

- 新增后端入口 **`POST /api/document/:moduleId/:recordId/change-draft`**（`DocumentVersionService.saveChangeDraft`）：
  冻结单据 → 复制当前版本为 `version=max+1, status=0` 的**草稿新版本**，再交由引擎 `saveModuleRecord` 应用编辑值
  （复用其列级写权限校验、唯一性校验与 `source=save` 字段级审计）；**不创建审批实例**。
  当前已是草稿则原地保存；审批在途则拒绝。应用失败时回滚刚复制的草稿行（不留空副本）。
- 普通保存后**不再跳回列表**（`views/data/index.vue`）：停留在单据页，便于接着「提交审批」。

**③ 全流程无弹窗**
- 新增 `store/notice.js` + `components/common/InlineNotice.vue`：动作栏上方**内联提示条**（成功/信息 5 秒淡出、错误常驻、可手动关闭），
  替代 `DynamicForm` / `DocumentView` 中全部 `alert`（保存成功、校验失败、后端错误、审批结果）。
- 提交审批「变更事由」与驳回「驳回理由」由 `window.prompt` 改为**底部内联输入行**（输入框 + 确认/取消，Enter 确认、Esc 取消），
  不遮挡页面、无需模态框。表单独立模式的「取消/关闭」只保留在头部，底部不再重复。

### 4.9 日志字段标识与配置入口（r30）

日志表 `data_change_log.field_name` 存的是**物理列名**（`remark` / `amount` / `tag_id`），展示时统一转换为元数据里配置的**字段标识**：

| 展示元素 | 取值来源 | 配置入口 |
|---|---|---|
| 字段标识（备注 / 金额 / 单据状态 / 单价…） | `field_meta.label` → 模块元数据 `fields[].label` | **ER 图模型页 `/diagram`** → 选中表 → 右侧 Inspector「字段」区每行的**「标签」**输入框 → 保存（`POST /api/diagram` → `saveSchema` 更新 `field_meta.label`） |
| 表显示名（订单明细#9） | `table_meta.display_name` → 元数据 `tableNameLabel` | 同页 Inspector 的**「显示名称」** |
| 关联字段（标签 + 目标名称） | `relation.rightTableLabel` + 右表 `displayField`（r27） | 关系定义 + 右表字段标识 |
| 被删行原值快照 | 同上字段标识逐列渲染（`商品名称: 鞋子 · 数量: 2 · 单价: 300`） | 同字段标识 |

- 共用工具 **`utils/fieldLabel.js`**：`buildLabelIndex(meta)`（主表 + 子表 + 关联参考表）、`fieldLabelOf`（`deleted`→「整行」）、`tableLabelOf`（去「表」后缀）、`physicalNameOf`。
  **操作流水 `AuditLog` 与节点变动 `NodeChangeSummary` 共用同一解析器**（此前操作流水直接显示物理列名、节点变动自建 labelMap，两处不一致）。
- **物理列名不丢**：字段名与行 chip 的 `title` 悬停显示 `orders.remark` / `order_items#19`，便于对照数据库排查。
- `BeforeAfter` 新增 `nameOf` 解析器入参：对象快照（被删行原值）按「标识: 值」展示，不再裸露 `{"product_name":...}` JSON。
- 未配置 label 时后端 `getModuleMeta` 已回退为列名，前端再兜底一次，不会出现空白字段名。

## 5. 业务库 data_change_log（r7：唯一字段级审计表）

用户提供 MySQL DDL，SQLite 适配：`json→TEXT`（JSON 序列化值）、`datetime(3)→ISO 毫秒文本`、`bigint→INTEGER`。

```sql
CREATE TABLE IF NOT EXISTS data_change_log (
    id            INTEGER       PRIMARY KEY AUTOINCREMENT,  -- bigint PK AI
    module_code   VARCHAR(64)   NOT NULL DEFAULT '',        -- 模块编码 (meta.id, 如 'Order')
    root_table    VARCHAR(64)   NOT NULL DEFAULT '',        -- 根实体表名 (如 'orders')
    root_id       INTEGER       NOT NULL,                   -- 根实体逻辑 id (单据 logical_id)
    table_name    VARCHAR(64)   NOT NULL,                   -- 变更发生的物理表
    record_id     INTEGER       NOT NULL,                   -- 该表物理行 id
    field_name    VARCHAR(128)  NOT NULL,                   -- 变更字段；整行删除 → 'deleted'
    new_value     TEXT,                                     -- 变更后值 (JSON 序列化，只存新值)
    operator_id   INTEGER,                                  -- sys_user.id (角色直操作时空)
    mock_user_id  INTEGER,                                  -- 模拟他人时的被模拟者 id，否则空
    role_id       INTEGER,                                  -- role.id
    source        VARCHAR(32)   NOT NULL,                   -- realtime_save/save/submit/nature_switch/approval
    ref_id        VARCHAR(64),                              -- 同批引用 (审批 business_no / 审批日志 id / SAVE-时间戳)
    label         VARCHAR(255),                             -- 同批动作说明 (如 '订单主管审批-通过')
    op_time       VARCHAR(32)   NOT NULL                    -- datetime(3) 适配：ISO 毫秒时间文本
);
CREATE INDEX IF NOT EXISTS idx_root ON data_change_log(root_table, root_id, id);
```

### 5.1 字段级记录语义

- **每变更字段一行，只存变更后值**：`new_value = JSON.stringify(原值)`（null 保留 null）；不存 before。
- **主表**：逐业务字段 diff（排除系统/生命周期列 id/logical_id/version/status/created_at/updated_at）。
- **子表**（值对象，如 order_items）：按「业务列签名多重集」匹配——新增行**逐字段**记录、移除行记
  `field_name='deleted'`、内容未变的行不记。
- **中间表**（如 order_tags）：按 rightFk 集合 diff——新增链接记 `field_name=rightFk`（值=对端 id）、移除记 `deleted`。
- **整单删除**：每个物理版本行一条 `field_name='deleted'`（主表）。
- **同批一致**：一次保存/审批动作产生的所有行共享 `op_time`（毫秒）、`source`、`ref_id`、`label` 与操作人身份。

### 5.2 status 变迁日志（r7 决策②）

生命周期每次推进写一条 `field_name='status'`：

| 时机 | source | ref_id | label | 身份 |
|---|---|---|---|---|
| 提交变更（beginChange） | `submit` | 审批 business_no | `提交变更审批` | 提交人（sys_user） |
| 节点通过（advanceStatus/finalize） | `approval` | 审批日志 id | `节点名-通过` | 审批人（sys_user） |
| 驳回/撤回（cancelChange） | `approval` | 审批日志 id | `节点名-驳回` | 审批人（sys_user） |
| 还原（restoreVersion） | `approval` | null | `还原自 vN` | 还原操作人 |
| 直接保存（引擎 save） | `save` | `SAVE-时间戳` | `保存` | X-Role 角色（operator_id 空） |
| 删除单据（引擎 delete） | `save`/`approval` | `DEL-时间戳`/审批日志 id | `删除单据`/`节点名-通过` | 角色/审批人 |

### 5.3 身份映射（r7 决策③：注册表数值 ID）

- `operator_id = sys_user.id`：操作者是人员 code（如 `order_operator`）时解析；**角色直操作**（X-Role 如 `admin`）时为空。
- `role_id = role.id`：人员取其 `role_code` 对应角色；角色直操作取该角色。
- `mock_user_id`：仅「模拟他人」场景填被模拟者 id；当前无真实模拟登录，**恒 null**（保留 bigint 设计）。

### 5.4 查询 API（按 X-Role 脱敏）

- `GET /api/audit/:moduleId/:recordId/log` —— 字段级完整审计（按变更先后 id 升序）；
  无读权字段 `newValue='***'`（`masked=true`，`deleted` 行不脱敏）；operator/role 解析为展示名。
- `GET /api/audit/:moduleId/:recordId/status-summary` —— 基于 status 的汇总：
  `statusHistory[]`（status 变迁史）+ `batches[]`（按 ref_id 聚合，每批含 status 与字段变更）。
- `GET /api/workflow/changes/:businessNo?role=` —— 审批对比（修改前→修改后）：
  由**流程实例 baseline + payload** 推导，交引擎脱敏 + 漂移检测（不再依赖独立变更记录表）。
- `GET /api/workflow/record-log/:moduleId/:recordId`（r12）—— 单据级**审批节点日志**：跨该单据所有流程实例汇总
  `sys_approval_log`（id 升序），返回 `{id, businessNo, nodeName, action, operator, comment, time, isSystem, macroStatus}`，
  供日志抽屉「审批节点」页签（§4.7②）。

### 5.5 版本历史/详情的推导（r7 决策①）

- **版本列表** = orders 全部版本行 + `data_change_log` 主表变更元数据（摘要=字段:新值拼接、出处=submit 批次 ref_id、
  操作人=首条日志身份、RESTORE 由 label 前缀判定）+ 当前版本标记。
- **版本详情** = 按 `(logical_id, version)` 走引擎查询业务行（脱敏完整单据 DTO）+ 该物理行的主表变更记录。
- **原子性**：版本行复制/提案应用在业务事务内；审计日志在**事务提交后**写入（单连接池避免死锁），失败仅告警不影响业务。

### 5.1 种子单据的初始创建日志（r32 修订，移除 r31 运行时补记）

**设计确认**：正常通过引擎 `saveModuleRecord` 新建单据时，`auditBefore` 为空快照，新建落库后 `logDiff` 会把所有非空字段（主表业务字段 + 明细行字段 + 关联链接）完整写入 `data_change_log`（`source='save'`）。因此正常业务单据自诞生起就有完整审计链，后续修改天然回放出原值并显示「修改」，**不需要**在运行时 `logDiff` 动态补记「历史初始值」基线，前端也无需额外的「初始」徽章类型。

**种子数据对齐**：
1. **移除运行时补记（r32）**：回退 `DataChangeLogService.logDiff` 中的 `BASELINE_LABEL` / `loggedFieldKeys` 动态补记逻辑，以及前端 `changeLog.js` / `AuditLog.vue` / `NodeChangeSummary.vue` / `BeforeAfter.vue` 中的 `baseline` 特判，保持「新增 / 修改 / 删除」三类纯粹语义。
2. **保留 `op_time ASC, id ASC` 时间序回放**：审计查询与分组统一按变更发生时间排序，同批次按 `id` 保序。
3. **`sql/init_business.sql` 种子脚本同步写入初始创建日志**：在插入种子订单 1/2/3、明细及标签后，按与 API 新建完全一致的格式写入初始 `data_change_log`（`SAVE-SEED-1/2/3`），存量库同步补齐种子创建记录，使种子单据与正常新建单据行为完全一致。

## 6. 身份与引用语义

- **对外 record id = `logical_id`**：引擎查询响应主表行将 `id` remap 为 `logical_id`（前端/审批无感）。
- 审批 `target_record_id`、前端编辑/删除、版本 API 路径参数全部用 `logical_id`。
- 物理 id 仅引擎内部用于定位版本行与子表外键；`data_change_log.record_id` 存物理行 id、`root_id` 存逻辑 id。

## 7. 引擎行为契约

| 操作 | 行为 |
|---|---|
| 列表查询 | 主表注入「当前版本」谓词（§4），历史/取消版本不出现 |
| 详情查询 `id`(=logical_id) | `WHERE logical_id=? AND status<>-99 ORDER BY version DESC LIMIT 1`；`?version=N` 可查任意版本（含历史/在途/取消）；子表按该物理 id 级联 |
| 直接保存（非审批） | 仅当前 `status=0`（草稿）允许原地更新；`(0,99)`/99/-99 一律拒绝（须走变更审批）；commit 后写字段级 save 审计 |
| 发起变更（当前已归档 99/-99） | 校验无在途 → 复制当前主表+明细+标签 → 新版本行（version=max+1、status=1、应用提案）→ 成为当前；写 submit 审计（diff+status） |
| 发起变更（当前草稿 0） | 原地应用提案、status→1；写 submit 审计（不产生新版本） |
| 提交审批 / 节点推进 | 当前版本行 status：0→1；每节点通过推进到步骤序号；每次变迁写 status 审计（节点名-通过） |
| 审批通过（终审） | 当前版本行 status → **99**（归档）；写 status 审计；历史版本零改动 |
| 驳回/撤回 | 当前在途版本 status → **-99**（取消归档）；当前回退上一未取消版本；写 status 审计（节点名-驳回） |
| 还原历史版本 | 复制目标版本主表+明细+标签 → 新版本（version=max+1、status=99、label=还原自 vN），不破坏版本链；写还原 diff+status 审计 |
| 删除单据 | 按 logical_id 删除全部版本的主表行及明细/标签；每物理版本行写一条 deleted 审计 |
| order_no 查重 | 创建/生成新版本前对当前版本行校验单号唯一 |

## 8. 存量库迁移（SQLite 需重建表以改约束/类型）

1. **orders 重建**（仅当缺 logical_id）：建 `orders_new`（§4 schema），回填 `logical_id=id, version=1, status=0`，
   `DROP orders; RENAME orders_new TO orders;` 建 §4 索引。
2. **归档值对齐（r6，幂等）**：`UPDATE orders SET status=99 WHERE status=100; UPDATE ... status=-99 WHERE status=-100;`
   重建 `ux_orders_one_in_approval`（`status>0 AND status<99`）。
3. **审计表替换（r7）**：drop 配置库 `sys_change_patch` / `sys_document_version`（r6）；
   **drop 业务库 `sys_document_change`**（r7，用户约定替换不保留）；业务库建 `data_change_log` + `idx_root`（§5）。
4. **order_items / order_tags**：无需改动。
5. **迁移幂等**：orders 以 logical_id 列判定；归档值 UPDATE / 索引重建 / 建表删表均幂等。
6. **种子与前端**：种子 status=0 草稿；前端 status 值→文案映射（99/-99）。

## 9. 复用与扩展收益

- **脱敏自动生效**：版本查询与审计日志均按角色列级脱敏。
- **渲染零新增**：版本详情/在途提案返回与正常查询一致的嵌套 DTO → 前端复用 `DynamicTable`/`DynamicForm`。
- **SQL 可对比**：版本差异用 SQL/引擎直接计算；审计按 `idx_root(root_table, root_id, id)` 高效检索。
- **业务库自包含**：审计与版本行同库；跨模块统一查 `data_change_log`（module_code/root_table 定位）。
- **schema 演进一致**：业务表加列自动适用所有版本（同表）。
- **审计友好**：字段级、只存新值、批次可聚合（ref_id）、status 变迁可汇总；历史版本不可变，取消版本以 -99 保留。
- **扩展性**：新模块主表带 `logical_id`/`version` + 数值 status + 两索引，子表照旧，审计复用同一张表。

## 10. 风险与注意

- 业务表行数随版本增长；业务列表/详情必须经引擎「当前版本」谓词，裸 SQL 直查会混入历史/取消行。
- `order_no` 唯一性改为「当前版本唯一」，由引擎写入校验保证。
- 物理 id 变化：对外引用切到 logical_id（引擎 remap 后前端无感）。
- status 语义（VARCHAR→INTEGER 生命周期，归档 99/-99）：前端映射、workflow 回写、回归用例同步适配。
- 冻结/在途锁定：引擎写入路径 + 前端按钮态共同落实（99/-99 禁改、(0,99) 禁重复发起）。
- 审计日志在事务提交后写入（单连接池防死锁）：极端情况下业务成功而日志缺失仅告警，不回滚业务。
- 迁移涉及表重建，需事务/备份保护；演示库可全新重建规避。

---

## 11. 实施落地（r7）

**后端（lumina-server）**
- `src/audit/data-change-log.service.ts`（新增）：`resolveIdentity`（code→注册表 ID）、`snapshot`/`logDiff`
  （主表字段 diff + 子表签名多重集 diff + 中间表集合 diff）、`logStatus`、`logDelete`、`decorate`（JSON 解析+脱敏+身份名）、
  `getChangeLog`/`getRecordChanges`/`getStatusSummary`。同批共享 op_time/身份/source/ref_id/label。
- `src/audit/data-change-log.module.ts` / `data-change-log.controller.ts`（新增）：`GET /audit/:moduleId/:recordId/log`、
  `GET /audit/:moduleId/:recordId/status-summary`（X-Role 脱敏）；注册进 AppModule。
- `engine.service.ts`：构造注入 DataChangeLogService；save 前捕获快照、**commit 后** logDiff（source=save）；
  delete **commit 后** logDelete（每物理版本行 deleted，支持传入审批身份）。
- `document-version.service.ts`：去除 sys_document_change 读写——`beginChange`（INSERT/草稿原地/冻结复制）commit 后
  写 submit diff+status；`advanceStatus`/`finalizeChange`/`cancelChange` 写 approval status（approvalCtx 取最近审批日志：
  操作人/节点名-通过/驳回，ref_id=日志 id）；`restoreVersion` 写还原 diff+status；`listVersions`/`getVersion` 由
  orders 版本行 + data_change_log 推导；`getChangeSet` 由实例 baseline+payload 推导（引擎脱敏+漂移检测）。
- `database.service.ts`：`ensureChangeVersionTables` 改为 drop `sys_document_change` + 建 `data_change_log`（§5 DDL）+ `idx_root`。
- `sql/init_business.sql`：sys_document_change DDL 替换为 data_change_log；`sql/init_config.sql` 注释同步。
- `workflow.service.ts`：钩子时序不变（config 事务 commit 后调用），注释同步。

**前端（lumina-vue）**
- 无需改动：VersionHistory 消费契约（versionNo/status/isCurrent/source/changeSummary/operator/createdAt）保持；
  operator 现为解析后的展示名（identity 映射对未知值原样透传）；ChangeDiff 消费 fields/changedCount/driftFields/hasBaseline 保持。

## 12. 验证（r7 全量 + r8 变更入口 + r9 状态规范化 + r10 审批中编辑 + r11 审批视图 UI + r12 三类日志 + r13 版本切换器 + r14 节点日志过滤编辑 + r15 变更类型标注 + r16 操作流水原值 + r17 原值新值高对比 + r18 chip 缩进与空值区分 + r19 空字符串删除线修复 + r20 操作人分区与 status 普通字段 + r21 编辑员刷新死循环修复 + r22 操作人统一与批次合并 + r23 流水账去节点标签 + r24 明细修改按行 id + r25 节点变动删除原值与端到端测试 + r26 提交携带标签明细 + r27 关联变更友好展示 + r28 底部动作栏与保存提交拆分 + r29 草稿保存/提交语义加固 + r30 日志字段标识转换 + r31 历史数据审计基线 + r32 移除运行时补记与种子日志对齐，全部通过）

**r32（移除运行时「历史初始值」补记，回归正常创建日志模型 + 种子数据对齐）**
- 用户明确：**不需要补记**——之前的问题纯粹是因为 seed 数据直接 SQL 插入、没有 `data_change_log`，正常新增单据本身没有问题。
- 调整：
  - **代码精简**：移除 `DataChangeLogService` 中的 `BASELINE_LABEL` / `loggedFieldKeys` 及 `logDiff` 动态补基线逻辑；移除前端 `changeLog.js`、`AuditLog.vue`、`NodeChangeSummary.vue`、`BeforeAfter.vue` 中的 `baseline`（「初始」徽章）分支，恢复纯粹的「新增 / 修改 / 删除」三态；保留 `op_time ASC, id ASC` 时间序查询。
  - **种子对齐**：`sql/init_business.sql` 为种子订单 1/2/3 补充与正常 API 新建一致的初始 `data_change_log` 记录（`SAVE-SEED-1/2/3`）；存量库清理 r31 的 2 条 `历史初始值`，补齐订单 1/2/3 的种子创建记录。
- **验证**：
  - `init_business.sql` 在全新内存 SQLite 库执行零错误，产出完整种子创建日志；
  - 正常 API 新建探针单据（amount=500、明细单价=500、remark=null）→ 二次编辑改为 580 并填备注 → 真实组件渲染为 `修改 金额 500→580`、`修改 单价 500→580`、`新增 备注 null→正常修改`，无任何「初始」条目；
  - 用户 order3 真实组件渲染：首笔创建记录 + 提交审批 + 审批编辑（`修改 金额 350→360`、`修改 备注 加急处理121→加急处理`、`修改 单价 [订单明细#5] 50→60`、`删除 标签 赠品`）；order2 同样完整。
  - 前后端 build 均 exit 0；探针（logical_id 101）精确清理；用户 order1/2/3 业务数据与在途实例未改动。

**r31（历史/种子数据首次变更被误记为「新增」修复，前后端 + 存量数据修复）**
- 现象（用户实测）：金额从 **350 改成 360**，日志却显示「新增 金额 null → 360」；鼠标垫单价 **50 → 60** 同样显示为新增。
- 根因：用户判断正确——**历史/种子数据没有 data_change_log 记录**。审计只存变更后值，原值靠回放重建；这些字段首次变更时回放不到原值 → `before=null` → 判为新增。
- 修复见 §5.1：`logDiff` 首次变更某字段时补记「历史初始值」基线（独立批次、早 1ms、变更前确有值才补、只补一次）；审计回放改按 `op_time ASC, id ASC`；
  展示层把基线作为运行值起点——操作流水显示中性「初始」徽章，节点变动不计入变更。
- **验证**：
  - **存量修复（用户 order3）**：从在途实例 `baseline`（`amount:350`）与种子 SQL（`鼠标垫 50.00`）补回两条历史初始值 →
    真实组件渲染为 **`修改 金额 350 → 360`**、**`修改 单价 [订单明细#5] 50 → 60`**（操作流水另有中性 `初始 金额 350` / `初始 单价 50`；节点变动不显示基线）。
  - **自动补基线（探针：直接 SQL 插入无审计的 legacy 单据 amount=777 / 明细 price=70 / remark=NULL）**：经 API 改为 888 / 90 并首次填写备注、加标签 →
    审计自动产出 `历史初始值 amount=777`、`历史初始值 price=70`（op_time 早 1ms），渲染为 `修改 金额 777→888`、`修改 单价 70→90`，
    而 **备注（原为 NULL）与新增标签仍是「新增」**（不误补基线）。
  - **不重复补记**：同一单据第二次编辑（888→999）后历史初始值仍为 2 条；**API 新建单据**无任何历史初始值、全部为新增。
- 前后端 build 均 exit 0；探针（logical_id 99/100）精确清理；用户 order1/2/3 业务值未改动，仅新增 2 条基线审计条目。

**r30（日志字段名 → 配置的字段标识，前端）**
- 需求：日志里把字段名转换为**字段标识**，并确认标识的配置入口（见 §4.9：`field_meta.label`，ER 图模型页 Inspector「标签」；表显示名为「显示名称」）。
- 改动：新增共用 `utils/fieldLabel.js`；`AuditLog`（原样显示物理列名）与 `NodeChangeSummary`（原自建 labelMap）统一改用它；
  行 chip 由 `order_items#19` 改为 `订单明细#19`；`BeforeAfter` 新增 `nameOf`，被删行原值快照按「标识: 值」渲染；物理列名保留在 `title` 悬停。
- **验证（jsdom 挂载真实两视图 + 真实后端；探针覆盖主表/明细/关联/删除行/status）**：
  - 操作流水与节点变动均渲染 `订单号 / 客户ID / 金额 / 备注 / 商品名称 / 数量 / 单价 / 单据状态 / 标签`，**可见文本不含任何物理列名**；
  - 明细 chip 全部为 `订单明细#18/19/20`，`title` 仍为 `order_items.product_name`、`order_items#19`；
  - 删除行渲染 `[删除] 整行 [订单明细#19] 商品名称: 鞋子 · 数量: 2 · 单价: 300 → 已删除`（不再是 JSON 裸列名）；
  - **配置联动实测**：把 `order_items.qty` 的 `field_meta.label` 临时改为「数量(件)」→ 两视图立即显示「数量(件)」（含删除快照），随后**已还原为「数量」**并复核；
  - 用户预览真实单据 order2 的流水渲染为 `[新增] 备注 … / [新增] 标签 特价 / [修改] 备注 … / [删除] 标签 特价`。
- 前端 build 0；探针（logical_id 18 及其唯一实例）精确清理；用户 order2/order3 数据未受影响，临时改动的字段标识已还原。

**r29（草稿态「保存＝更新表单 / 提交＝进入审批」语义确认与加固，前端）**
- 用户明确：草稿状态下有保存和提交两个按钮，**保存只进行表单更新，提交则让单据进入审批流程**。r28 的拆分已符合，本轮做语义加固与逐条验证。
- 加固：
  - 保存后就地 `loadRecordDetails()` 回读落库值，**不再重挂载表单**（`DocumentView.onSaved` 去掉 `formKey++`，仅刷新头部/版本/审批上下文）——保存的观感与语义都是「只更新内容」；
  - 保存成功提示改为「已保存，单据仍为草稿；需要审批时再点「提交审批」。」；
  - 草稿态底部常驻提示「草稿：保存仅更新表单内容，提交审批后进入审批流程」；两个按钮 tooltip 同步为「仅更新表单内容并落库，保持草稿」/「让单据进入审批流程」。
- **逐条验证（jsdom 挂载真实 `DocumentView` + 真实后端，点击后直接查库断言）**：
  - 草稿初始 `status=0, version=1, tags=[1], instances=0`；
  - 改备注 + 勾选「退货」→ 点**保存** → 库中 `remark` 更新、`tags=[1,3]`，而 `status=0`、`version=1`、`instances=0` **全部不变**；表单输入节点引用不变（**未重挂载**）；提示「已保存，单据仍为草稿…」；提交按钮仍在；
  - 改金额 888 → 点**提交审批** → 内联填写事由 → 确认 → 库中 `status=1`、`instances=1(macro=1)`、`version=1`（**草稿原地进审批，不产生新版本**）、金额 888 一并落库；头部显示「订单主管审批中」，底部转为 `保存修改 | 通过 | 驳回 | 日志`；
  - 16 项断言全通过，`alert/prompt/confirm` 调用 0 次。前端 build 0；探针（logical_id 17 及其唯一实例）已精确清理，用户 order3 未受影响。

**r28（底部动作栏小尺寸统一 + 保存/提交拆分 + 无弹窗，前后端）**
- 现象：底部按钮过大、与其他页面风格不统一；「保存变更（生成新版本）」把保存与提交合并成一个动作；保存/提交/驳回依赖 `alert` / `window.prompt` 弹窗。
- 改动见 §4.8：共享 `utils/ui.js` 按钮语言；`bottomActions` 全模式拆分保存与提交；新增 `change-draft` 接口把变更副本保存为草稿新版本（不发起审批）；
  `store/notice.js` + `InlineNotice.vue` 内联提示替代全部 alert；提交事由/驳回理由改为底部内联输入行；保存后停留在单据页。
- **后端探针（live API，已按 logical_id / target_record_id 精确清理）**：
  - 冻结单据 v1(99) → `change-draft` → 返回 `{versionNo:2, created:true}`，当前行 `status=0`、金额/备注/标签/明细均落库，**审批实例数不变（仍 1 条已完结）**；
  - `viewer` 调 `change-draft` → `400 表 [orders] 字段 [remark] 不允许修改`，**版本数 2→2 不变**（失败回滚不留空副本）；
  - 随后单独 `workflow/start` → 新实例生成、`status=1`，证明「保存」与「提交」互不耦合。
- **前端交互验证（jsdom 挂载真实 `DocumentView` / `DynamicForm` + 真实后端，弹窗守卫计数）**：
  - 草稿：底部 `保存 | 提交审批 | 日志`，无合并式按钮，全部按钮 `px-3 py-1.5 / text-xs`；点保存 → 内联「已保存。」且提交按钮仍在；点提交审批 → **内联事由输入**（非 prompt）→ 确认 → 内联「已提交审批…」；
  - 在途：`保存修改 | 通过 | 驳回 | 日志`；点驳回 → **内联理由输入** → 确认 → 内联「已驳回…」；点保存修改 → 内联「修改已保存…」且节点未推进；
  - 冻结：`变更 | 日志` → 点变更 → `取消变更 | 保存草稿 | 提交审批 | 日志` → 点保存草稿 → 内联「已保存为草稿 v4…」→ 回到 `保存 | 提交审批`；
  - 新建：仅 `保存` → 保存后内联「已创建草稿…」→ **停留在单据页并切到新 id**，`提交审批` 随即出现；
  - 独立表单（非嵌入）底部同样拆分且小尺寸，取消/关闭只在头部不重复；
  - **全部场景 `alert/prompt/confirm` 调用次数 = 0**，无 Vue 运行时错误；用户真实单据 order3 渲染 `保存修改 | 通过 | 驳回 | 日志` 全部小尺寸。
- 前后端 build 均 exit 0；探针数据（logical_id 10/12/14/16 及其审批实例）已精确清理，用户预览数据 order3 未受影响。

**r27（关联 N:M 变更友好展示，前后端）**
- 现象：日志里关联变更显示为「新增 `tag_id` [order_tags#25] `null` → `2`」——外键列名、中间表物理行号、目标主键三者对用户都无意义。
- 展示层（`utils/relationLog.js` 共享工具，操作流水 / 节点变动共用）：
  - 字段名取关系右表标签并去「表」后缀（`标签表` → `标签`），不再显示 `tag_id`；
  - 隐藏中间表物理行号 chip（`[order_tags#25]`），中间表行号对用户无意义；
  - 值改为**目标名称**（`2` → `加急`），名称取自关系右表候选项接口（与表单勾选框同源、按角色脱敏），取不到回退 `#id`；
  - `BeforeAfter` 新增 **单值模式**（`single`）：新增=翠绿名称 chip、移除=玫红删除线名称 chip，不再显示 `null → 2` / `{"tag_id":2} → 已删除`。
- 后端 `data-change-log.service.ts`：
  - `logDiff` 移除链接时 `field_name='deleted'` 且 **`new_value` 保留被移除的目标 id**（其它表删除仍记 null），使「移除了哪个标签」可展示，不依赖历史回放；
  - `decorate` 对中间表删除行按 **外键列**判权脱敏（与新增链接一致），避免同一角色「新增 ***、移除却显示名称」的不一致。
- 节点变动：关联链接按**目标 id**（而非中间表物理行号，全删再插不稳定）归并净变更；本节点内「加了又移除」净无变化不展示；脱敏条目目标不可见，退回按物理行分列。
- 兼容性：历史日志（移除未记 id）回退到回放行快照取目标 id；名称缺失回退 `#id`；完全未知显示「未知关联」。
- 验证（jsdom 挂载**真实组件** + 真实后端 API，渲染文案断言）：
  - 探针 TEST-R27：草稿标签 [VIP,加急] → 提交加「退货」→ 审批中编辑加「特价」删「加急」→ 同节点内加「赠品」又移除；
  - 操作流水渲染：`新增 标签 VIP/加急/退货/特价/赠品`、`删除 标签 加急/赠品`（流水账保留每次操作）；
  - 节点变动渲染：同节点加了又删的「赠品」不出现，其余按节点净变更展示；
  - 两视图均 **不含 `tag_id` / `order_tags#`**；明细行仍为 `[order_items#9] 修改 单价 300→100`（无回归）；
  - `editor` 脱敏视角：新增/移除一律 `标签 ***`，不泄漏 id 或名称；
  - 用户预览中的真实单据 order3（`order_tags#25 tag_id=2`，即反馈原文那行）渲染为 **`新增 标签 加急`**。
- 前后端 build 均 exit 0；探针数据按 root_id / business_no 精确清理，用户预览数据未受影响。

**r26（草稿提交丢失新选标签/明细修复，前端）**
- 现象：N:M 标签新选择「没保存成功且日志没有体现」。
- 根因：`DynamicForm.submitApproval` 仅在 `changeMode`（冻结变更）时把子表+多对多关联放进提案；**常规草稿提交只携带主表字段**，提交前在表单上新选的标签/明细被丢弃 → 未落库、无审计。`applyProposal` 取 `main = payload[t] || payload`，提案顶层带 `tags`/子表即可正确应用。
- 修复：`submitApproval` **恒携带**子表明细 + 多对多关联（去掉 `if (changeMode)` 条件），草稿提交与冻结变更一致，提交前编辑随提案落库并审计。
- 前端 `npm run build` exit 0；`DynamicForm` dev 转换 200。
- **探针对照（live API，已精确清理）**：草稿含标签 [1,2]，主表-only 提交 → 标签不变（新选丢失，复现）；提案携带 tags [1,2,3] 提交 → 标签 [1,2,3] 落库、审计 submit 批 `tag_id=3`（修复）。常规保存与审批中编辑路径本就正确（探针验证）。
- 数据恢复一致基线：orders 3 草稿、change_log 0、instances 0、order_tags 种子 5 行（清理时误删用户在预览提交的 order3 实例，已将 order3 复原为草稿并保留其备注「加急处理」、删除孤儿 submit 日志）。

**r25（节点变动删除行原值快照 + 端到端测试验证，前端）**
- 数据重置：应用户要求停 API → 删 business.db（重启自动按 init_business.sql 重新种子化：3 草稿订单 + 明细/标签，审计清零）→ 清 config.db 工作流运行时（instance/task/log，保留 chain_config）→ 重启。
- `NodeChangeSummary` 删除行原值修复：`deleted`  entry 的 `before` 由运行值按 `表:行:` 前缀重建被删行字段快照（与操作流水 `annotateChangeTypes` 一致），并清除该行运行值；此前删除行原值显示 `null`。
- 前端 `npm run build` exit 0；`NodeChangeSummary` dev 转换 200。
- **端到端测试（live API，探针已精确清理）**：建单含 2 明细（衣服/400、鞋子/300）→ 提交进审批 → 审批中编辑①改价 400→100 ②加行帽子/50 ③删行鞋子。
  - **操作流水**：`[修改] price 400→100`、`[新增] 帽子 product_name/qty/price`、`[删除] 鞋子 {product_name,qty,price}`。
  - **节点变动**：发起提交=明细新增；订单主管审批=`[修改] price 400→100`、`[新增] 帽子`、`[删除] 鞋子 {content}`（原值快照已显示）。两视图一致。
  - 探针 1 单 + 2 明细 + 16 日志行 + 实例/任务/日志已停 API 事务删除，orders 复原 3、change_log 0、instances 0。

**r24（订单明细修改不再删除+新增——子表按行 id 原地更新与 diff，后端）**
- 现象：编辑订单明细（如改价）在操作流水里总是「删除整行 + 新增整行」，而非字段「修改」。
- 根因：① `applyProposal`（审批中编辑/提交）子表「删全部+重插」→ 行 id 变化；② `logDiff` 子表按「整行值签名多重集」匹配 → 改价使签名变化被判为不同行。
- 修复：① `applyProposal` 子表改为**按行 id 原地更新**（`existingIds` 校验：仅更新确属本物理父行的 id；新版本行/旧版本 id 项按新增插入，避免误改其他版本），删除仅针对被移除的 id；
  ② `logDiff` 子表改为**按行 id 匹配**：同 id 行仅记变化字段（修改）、新 id 行逐字段（新增）、移除 id 行（deleted）。
- 后端 `npm run build` exit 0；API 重启加载新 dist。
- **端到端探针核验（已精确清理）**：建草稿含 2 明细（衣服/400、鞋子/300，行 id 29/30）→ 提交进入审批 → 审批中编辑改价为 100/200（同 id）→ 审计编辑批仅 `price rec29 400→100`、`price rec30 300→200`，前端回放判为 **[修改]**，无删除/新增、无未变字段。探针 2 单 + 明细 + 26 日志行 + 流程实例/任务/日志已停 API 事务删除，orders 复原 5 行、instances 复原 3、order6 完好。
- 注：冻结单据「变更」生成新版本时子表为新物理行，审计仍呈新增/删除（属新版本复制，语义正确）；本次修复针对在途编辑与原地保存的常见场景。

**r23（操作流水回归流水账——批次头仅时间，去审批节点动作标签，纯前端）**
- 按用户要求「操作流水中不需要单独列出『审批 订单主管审批-编辑』这些状态，应该是流水账」：`AuditLog` 批次块头由 `source 徽章 + label + op_time` 改为 **仅 `Clock + op_time`**；
  审批节点动作标签（订单主管审批-编辑/通过、财务审核-编辑等）不再在操作流水①列出（归「审批节点」日志②）。保留操作人分区、同一次操作字段合并、status 普通字段、原值→新值 chip。
- 移除不再使用的 `sourceText/sourceBadge`；新增 `Clock` 图标导入。
- 前端 `npm run build` exit 0；`AuditLog` dev 转换 200，无 `sourceText/sourceBadge/b.label` 残留；未污染预览库。

**r22（操作流水操作人统一为数据中心身份 + 同一次操作字段合并，前后端）**
- **操作人统一**：审计/展示操作人取数据中心当前人员 `appState.currentUser`，与权限/路由身份（`effectiveRole`/工作流身份）解耦。
  后端：`saveModuleRecord` 增 `auditOperator`（`X-Operator` 头）；`WorkflowTaskPayload`/`WorkflowProposalPayload` 增 `operator`，`sys_approval_log.operator`/`applyInFlightEdit.operatorCode` 取 `operator ?? userId`（鉴权仍 `userId`）；`resolveIdentity` 角色码→代表人员。
  前端：`dataEngine.save` 发 `X-Operator`；`DocumentView` `auditOperator=currentUser` 用于 submit/approve；`DynamicForm` 保存/审批中编辑传 `currentUser`。
- **批次合并**：`AuditLog` 操作人分区内再按 `ref_id + op_time` 分批，同一次操作字段（含新增）合并一块、不同时间分开；分区头显示「N 条变更 · M 次操作」。
- 后端 `npm run build` exit 0、前端 `npm run build` exit 0；改动 SFC/JS dev 转换 200；API 重启加载新 dist。
- **探针核验（已精确清理）**：`X-Role=admin`+`X-Operator=order_editor` 保存 → 审计 `operator_id=2 / 订单编辑员`；`X-Operator=editor`（角色码）→ 回退解析亦 `operator_id=2`。探针 2 单 + 8 日志行已停 API 事务删除，orders 复原 5 行、order6(ORDER-001) 完好。
- **分组仿真（order6 实数据）**：单操作人分区下 8 次操作批次，save 批 4 字段合并、submit/通过各 1 status、各编辑批按 op_time 分开。未污染预览库。

**r21（切换到订单编辑员后登记单一直刷新——死循环修复，纯前端）**
- 现象：数据中心角色切到「订单编辑员」(editor) 后，审批在途单据表单持续刷新。
- 根因：`DynamicForm` `watch(effectiveRole)` 调完整 `loadMetadataAndPermissions`，其同步清空 `formData`（`status→null`）使 `docStatus→0`、`inFlight→false`、
  `effectiveRole` 由 `approvalRole`(admin) 翻转为 `activeRole`(editor)；异步 `loadRecordDetails` 恢复 `status` 又翻回 admin，反复触发 watcher → 死循环。
  admin 角色时 `effectiveRole` 两分支同为 admin，值不变故被掩盖；editor 等非 admin 角色两分支不同才振荡。
- 修复：新增 `reloadPermissions`（仅取 `clientGetPermissions(moduleId, effectiveRole)` 写 `rolePermissions`，不动 `formData`/不重读记录），`watch(effectiveRole)` 改调它。
- 前端 `npm run build` exit 0；DynamicForm dev 转换 200。
- **Vue 响应式仿真核验**：旧逻辑（effectiveRole→完整重载）重载 41+ 次被安全阀截断（死循环复现）；新逻辑仅首次挂载 1 次完整加载 + 2 次纯权限重载，`effectiveRole` 稳定 admin，循环消除。未污染预览库。

**r20（操作流水以操作人分区 + status 视为普通字段 + "" 去删除线，纯前端）**
- `AuditLog.vue` 由按 `ref_id` 批次分组改为**按操作人分区**（`operatorId` 优先、其次操作人名、系统兜底；分区按首条变更时间升序，组内 id 升序）；
  分区头 `操作人 + 变更条数`，每条字段变更行含 `类型徽章 + 字段名 + source 徽章 + label + op_time`，下挂缩进 BeforeAfter chip。
- **status 视为普通字段**：不再作批次头特殊徽章，而是成行展示（`beforeVal/afterVal` 对 status 用 `formatStatus` 规范化文案，null 仍 null），同样记录操作人。
- `BeforeAfter.vue` 移除 r19 的显式横线叠层，**空字符串 `""` 不再加删除线**（`isEmptyBefore` 时省略 `line-through`），普通值仍保留删除线。
- 前端 `npm run build` exit 0；两 SFC dev 转换 200；AuditLog 无 `batches/dotClass/badgeClass/statusBefore` 残留。
- **order6 回放核验**：单操作人分区「系统管理员」10 条变更，status 成行（`null→1` 新增、`1→2` 修改）与 remark/tag_id 等按时间 interleaved；`remark ""→加急` 原值 `""` 无删除线。未污染预览库。

**r19（空字符串 "" 删除线可见性修复，纯前端）**
- 现象：`""` 原值 chip 的删除线看不见。根因：双引号字形位于行盒上部，CSS `line-through` 画在中线（x-height 中部）落在引号下方，未穿过引号；普通文本（如「加急」）不受影响。
- 修复：`BeforeAfter.vue` 空字符串原值 chip 改用显式横线 `absolute left-1 right-1 top-[30%] h-[1.5px] bg-rose-500/80` 叠在引号高度处；普通值仍用 `line-through`。
- 前端 `npm run build` exit 0；构建产物 CSS 含 `.top-\[30\%\]{top:30%}`、`.h-\[1\.5px\]{height:1.5px}`、`bg-rose-500\/80`；dev 转换 200；未污染预览库。

**r18（chip 缩进 + 去文字标签 + null/"" 区分，纯前端）**
- 前端 `npm run build` exit 0；`BeforeAfter.vue` 去掉「原值/新值」文字标签（箭头表意），`fmt` 区分 `null`/`undefined`→`null` 与空字符串→`""`；
  `AuditLog`/`NodeChangeSummary` 的 chip 行包 `ml-4 pl-4 border-l-2 border-outline-variant/25` 缩进引导。
- 三个 SFC 经 Vite dev 转换均 **200 无编译错误**；新增原值=`null`（中性斜体）、修改原值为 `""` 时显示 `""`（玫红删除线），二者不再混淆；未污染预览库。

**r17（原值/新值高对比 chip，纯前端）**
- 前端 `npm run build` exit 0；新增 `BeforeAfter.vue`（原值玫红删除线 chip / 新值翠绿加粗 chip + 「原值/新值」标签 + 箭头）；
  `AuditLog` 与 `NodeChangeSummary` 字段行改为「字段名/类型徽章一行 + BeforeAfter chip 另起一行」，移除各自冗余 `fmtVal/ArrowRight`。
- 三个改动/新增 SFC 经 Vite dev 转换均 **200 无编译错误**；构建产物 CSS 含 `rose-100/800/300`、`emerald-100/800/300`、`decoration-rose-400`（chip 配色生效）。
- 新增原值=中性「（空）」、删除新值=玫红「已删除」、脱敏斜体；未污染预览库。

**r16（操作流水展示原值→新值，纯前端）**
- 前端 `npm run build` exit 0；`AuditLog` 字段行改为 `[类型徽章] 字段：原值 → 新值`（加 ArrowRight），status 徽章含 `原状态 → 新状态`；
  `utils/changeLog.js annotateChangeTypes` 为删除行重建被删行字段快照作 before。
- 两个改动模块经 Vite dev 转换均 **200 无编译错误**。
- **原值核验（order6 实数据回放）**：remark ""→加急→加急123、status 1→2 均带原值；新增字段原值=—（null）；删除行原值=被删行快照。
- 未污染预览库。

**r15（操作流水/节点变动标注变更类型，纯前端）**
- 前端 `npm run build` exit 0；新增 `utils/changeLog.js`（`annotateChangeTypes`/`classifyChange`/`changeTypeText`/`changeTypeClass`）；
  `AuditLog` 每条字段行 + status 加变更类型徽章，`NodeChangeSummary` 每条净变更加变更类型徽章。
- 三个改动/新增模块经 Vite dev 转换均 **200 无编译错误**。
- **分类核验（order6 实数据回放）**：save 批 order_no/customer_id/amount/remark=新增、submit status1=新增、订单主管审批 remark ""→加急=修改 + tag +2/+1=新增、status1→2=修改、财务审核 remark 加急→加急123=修改。判定符合「无历史值=新增、有历史值变化=修改、deleted=删除」。
- 未污染预览库。

**r14（审批节点日志仅展示审批操作，纯前端）**
- 前端 `npm run build` exit 0；`ApprovalNodeLog` 展示层过滤 `action==='edit'`，仅留 `submit/pass/reject`，并丢弃过滤后为空的实例分组。
- dev 转换 200；order6 实数据核验：record-log 5 条 → 过滤后 2 条（submit 发起 / pass 订单主管审批），3 条 edit 不再出现在「审批节点」页签。
- 后端 `record-log` 不变（仍含 edit，供「节点变动」映射）；编辑明细仍可在「操作流水/节点变动」查看；未污染预览库。

**r13（日志去版本历史 + 左上角版本切换器，纯前端）**
- 前端 `npm run build` exit 0；新增 `VersionSwitcher.vue`（左上角下拉版本切换器）；`DocumentLogDrawer` 移除「版本历史」页签 → 三页签（操作流水/审批节点/节点变动）；
  `DocumentView` 头部接入 `VersionSwitcher`、历史版本横幅加「回到当前版本」、移除 `@restored/onRestored` 与 `ChevronDown` 死引用。
- 三个改动/新增 SFC 经 Vite dev 转换均 **200 无编译错误**；无 `VersionHistory/onRestored/ChevronDown` 残留引用。
- 版本切换链路：`VersionSwitcher` 选中 → `selectedVersionNo` 变更 → 历史版本 `readonly` 重挂载表单；order3（v1/v2 均 99）可互切、order6（仅 v1 当前）切换器显示「当前」。
- 按用户要求前端不再提供版本还原入口（后端 restore 接口保留）；未污染预览库。

**r12（日志抽屉三类日志，前端 + 一个后端只读 API）**
- 双端 `npm run build` exit 0；新增 `ApprovalNodeLog.vue` / `NodeChangeSummary.vue`，重写 `AuditLog.vue`（字段级流水账）/ `DocumentLogDrawer.vue`（四页签）；
  后端新增 `GET /workflow/record-log/:moduleId/:recordId`（`getRecordApprovalLog`，跨实例汇总 sys_approval_log）+ `api/workflow.js getRecordLog`。
- 四个新增/改动 SFC 经 Vite dev 转换均 **200 无编译错误**；API 重启后新端点生效。
- **只读契约核验（不污染预览库）**：
  `GET /workflow/record-log/Order/6` → submit→edit×2(订单主管审批)→pass(订单主管审批)→edit(财务审核)；
  `GET /workflow/record-log/Order/3` → 两条流程各 submit→pass→pass（v1/v2）。
- **节点变动汇总算法核验**（回放 getLog + getRecordLog，order6/order3 实数据）：
  order6 → 发起提交[order_no/customer_id/amount 新增, status1] / 订单主管审批[remark ""→加急, tag +2/+1, status2] / 财务审核[remark 加急→加急123]；
  order3 → v1 三节点仅 status(1/2/99)、v2 发起提交[remark null→加急]+三节点 status。多版本按实例正确分段，净未变更字段已过滤。
- 三类日志数据源：①③ 业务库 `data_change_log`（字段级，按 X-Role 脱敏），② 配置库 `sys_approval_log`；未创建探针记录，预览库保持原样。

**r11（单据审批视图 UI，纯前端、后端零改动）**
- 前端 `npm run build` exit 0；新增 `DocumentView.vue` / `ApprovalStepper.vue` / `DocumentLogDrawer.vue` / `AuditLog.vue` / `api/audit.js`；
  `DynamicForm` 增 `embedded` 模式 + `bottomActions/statusHint` 暴露 + `badgeClass` 解构修复，表单主体沿用原堆叠样式；`index.vue` record mode 接入 `DocumentView`。
  按用户反馈「表单填写用原来的样式，不要切 tab」移除初版的摘要卡与带计数分页签（日志抽屉的三分页签保留）。
- 六个新增/改动 SFC 经 Vite dev 转换均 **200 无编译错误**；生产构建 3426 模块转换通过。
- **只读契约核验（不污染预览库，order6 ORDER-001 用户在途单据）**：
  `GET /workflow/instances?...recordId=6` → 实例 `macroStatus=1`、activeNodes=[财务审核]；
  `GET /workflow/panorama/:bizNo` → nodes=[订单主管审批 PASSED, 财务审核 ACTIVE]、tasks=[node1 PASS, node2 PENDING/finance_reviewer]（stepper 数据源）；
  `GET /document/Order/6/versions` → v1 status=2 isCurrent=true（版本下拉）；
  `GET /audit/Order/6/status-summary`（X-Role admin）→ statusHistory=[1 提交, 2 订单主管审批-通过] + batches（审计抽屉）。
- **通过/驳回 status-only 复核**：r11 未改后端；`handlePass/handleReject` 仅推进任务态与 `orders.status`（r10 探针 19/19 已证），
  前端 `handleTask` 仅调 `POST /workflow/handle/:businessNo`，审批动作不写业务数据；编辑提案（`bottomActions`）与通过分离。
- 未创建探针记录，用户预览库保持原样（order6 已由用户在预览中推进至财务审核节点 status=2）。

**r10（审批中编辑，前后端）**
- 双端 `npm run build` exit 0；新增 `POST /workflow/proposal/:businessNo` + `useApprovalEdit.js`；
  `ensureApproverEditPermission` 迁移实查（order_manager/finance_reviewer 业务字段=7、系统列=4，order_operator 仍 4）。
- **审批中编辑探针 19/19**（probe-approval-edit，throwaway 单据验证后清理）：
  草稿提交→status=1；当前节点 order_manager 编辑（主表+明细+标签）生效且 **status 不变**、实例 payload 同步更新；
  非当前节点 finance_reviewer 编辑被拒 **403** 且未生效；通过节点1→status=2；finance_reviewer 编辑生效 status 不变；
  终审→status=99 保留全部编辑；审计含 `订单主管审批-编辑`/`财务审核-编辑`（source=approval）。
- 验证后清理探针数据，保留用户预览库（orders 1/2 草稿、3 冻结 v1+v2、6 用户在途 ORDER-001）。

**r9（单据状态显示规范化，纯前端、状态值与后端零改动）**
- 前端 `npm run build` exit 0；新增 `utils/docStatus.js` + `composables/useDocStatus.js` + store 审批链缓存；
  `DynamicTable`/`VersionHistory` 移除重复 `formatStatus`，`DynamicForm`/`RecordApprovalPanel`/`Designer` 接入。
- **状态规范化探针 15/15**（probe-status）：实拉 `GET /workflow/config/Order` 得有序节点「订单主管审批 → 财务审核」；
  `formatDocStatus` 0→草稿、1→订单主管审批中、2→财务审核中、99→审批完结、-99→取消；无链/超链回退「审批中·步骤N」；
  null→—、非数值串原样；色调/徽章（含暗色）/`chainNodeName`/常量逐项校验。序号→节点名与后端 `getActiveStepIndex` 同序。

**r8（冻结单据「变更」入口，前端为主、后端零改动）**
- 前端 `npm run build` exit 0；`DynamicForm` 冻结态只读锁定 + 「变更」解锁副本 + 完整单据提案；`index.vue` 保存后重挂载。
- **变更入口探针 15/15**（probe-change-button）：冻结 v2 发起完整单据提案（主表 amount/remark + 明细替换 + 标签替换）→
  立即生成 v3（status=1）且主表/明细/标签全部应用 → 审批通过 v3=99 → **老版本 v2 主表/明细/标签逐项不变** →
  版本历史 v3=当前、v2=历史。验证后已清理探针数据，恢复用户预览库（order3=v1+v2 均 99）。
- 后端未改动，r7 全量回归（下）继续有效；frozen_only 复制新版本语义见 §4.2/§7。

**r7（全量回归）**
- 双端 `npm run build` exit 0。
- 存量迁移实查：业务库 `sys_document_change` 移除、`data_change_log` 建立（DDL/idx_root 与 §5 一致）。
- 全生命周期探针 **32/32**：草稿直存→发起 status=1→节点过 status=2→终审 **99** 归档→冻结再变更 v2→
  版本列表/脱敏详情(viewer remark='***')→restore v1→v3(RESTORE)→驳回 v4=**-99** 当前回退 v3。
- **字段级审计探针 42/42**（probe-audit，取代旧 probe-changeset）：
  save 批次（同批 ref_id/op_time、角色身份 role_id、主表/子表/中间表逐字段、不记 status、ISO 毫秒）；
  editor 增量 diff（子表删/增、链接删/增、未变不记、无写权字段不入日志）；
  submit 批次（人员 operator_id=4/role_id=4、status=1）；审批对比（baseline 推导 100→8888.88、viewer 脱敏）；
  节点 status 日志（订单主管审批-通过 op=5、财务审核-通过 op=6、ref_id=审批日志 id）；
  status 汇总（statusHistory [1,2,99]、批次聚合）；viewer 审计脱敏（remark='***'）；
  冻结再变更（日志指向 v2 物理行）；还原（RESTORE 批次、admin_sys→operator_id=1）；
  驳回（status=-99 节点名-驳回）；删除（4 版本行 deleted）。
- 既有回归 **E2E 10 + P0 24 + P1 14 + P2 27 全过**。
- 交付态 DB 全新初始化（3 草稿、0 审批实例、0 审计日志、6 用户/6 角色）。

### r33：字段变更补充所属单据与明细标识

- **根因**：操作流水和节点变动的主表及多对多字段没有显示单据归属；子表只有表名和物理行号。审批「变更内容」也没有目标单据提示，日志抽屉标题未标明当前单据。
- **修复**：日志抽屉显示单据标题及编号；操作流水批次、节点变动流程和每条字段变更显示单据标识，明细附表显示名、可读摘要与行号；关联仍用标签名称，不暴露中间表行号。审批变更对比展示模块、目标表、可读单号及记录 ID。字段与表名继续取配置元数据。
- **安全与边界**：业务单号及明细摘要依据角色字段 READ 权限返回，不可读时以 `#ID` 回退。摘要优先取当前业务行；已删除明细可从可读的历史字段值回退，因此摘要是定位辅助，并非变更当时快照。只有可确定物理行版本时才显示版本，无法确定的关联或已删行不猜测版本；抽屉日志仍覆盖该单据全部版本。
- **验证**：前后端生产构建通过；真实 API 对用户 Order 3 的主表、明细、关联与审批变更对比进行断言；jsdom 挂载真实 `AuditLog`、`NodeChangeSummary`、`ChangeDiff`、`DocumentLogDrawer` 并请求真实 API，管理员视角显示 `20240102003`、`鼠标垫`，无 READ 权限的测试角色不显示二者并回退 ID；共享标识函数新增 3 项自动测试通过。验证只读、未创建或删除业务数据。

### r34：日志页签更名

- 按用户要求将「节点变动」页签更名为「审批日志」，原有按节点汇总字段变更的内容和逻辑不变；「操作流水」「审批节点」页签保持不变。此前各轮记录中的「节点变动」均指该页签的旧名称。
- 验证：前端生产构建通过；jsdom 挂载真实日志抽屉并请求真实 API，确认三个页签名称和切换正常，「审批日志」仍展示 Order 3 的节点字段变更。测试只读，未修改业务数据。

### r35：通用表单计算联动方案

根据用户选择“平台通用能力、优先自动计算”，梳理 `DynamicForm`、普通保存、审批提案与版本化写入路径，提出规则模型、明细汇总、权限、精度、审计和版本一致性方案，详见 `doc/FORM_LINKAGE_DESIGN.md`。本轮为设计，尚未实现联动或修改业务数据；计算结果是否持久化、精度及权限策略仍需业务确认。

### r36：按关系选择关联数据并保存 ID

- **需求澄清**：此前将“联动”理解成自动计算不准确；用户实际希望部分关联字段选择名称，保存关联 ID。r35 计算文档仅为备选设计，未实施。
- **实现范围**：基于现有模块中主表到参考表 N:1 / 1:1 关系元数据，返回源列、目标列及显示列；表单对应字段显示下拉选项，选中后立即更新参考信息，保存或提交的仍是实际关联键。订单 `customer_id` 可选择客户并显示姓名、级别、电话；已有标签 N:M 多选不变。显示字段仍沿用平台现有首个字符串业务字段约定，并非新增可配置显示列。
- **权限与校验**：选项接口只允许模块配置内的参考表，主表关联列、参考键和显示列须有 READ；其余参考字段逐列脱敏。只读表单禁止修改，角色变化时清除旧权限下的选项与参考信息；失效关联不会静默改写。保存与审批提案校验目标存在，审批发起前亦校验，支持清除可选关联。当前没有跨库原子事务，审批发起前的校验与业务事务之间仍有并发删除窗口；现有审批流程在业务回写失败后可能保留流程实例，需后续专门处理。
- **限制**：当前只支持主表参考关系；明细外键选择、字典/枚举项和跨字段筛选尚未实现。候选项当前全量加载，尚无搜索/分页，不适合大数据量；显示列使用元数据约定，尚无配置界面。
- **验证**：前后端构建成功；后端 Jest 4 项（目标关系、脱敏和合法/非法关联）。真实 API + jsdom 挂载真实 `DynamicForm`：客户切换立即刷新参考资料，保存写入 ID、提交提案带 ID、清除为 null、viewer 只读；API 验证无效 ID 被拒，草稿提交和审批中编辑均正确保存 ID。探针按 logical_id / root_id / business_no 定向清理，用户单据未修改。

### r37：关联字段变更显示名称

- **根因**：日志只保存主表关联键；回放时没有将如 `customer_id: 2 → 1` 映射到参考表名称，因此用户看到的是数字。
- **修复**：操作流水、审批日志及审批变更对比使用模块主表参考关系元数据，读取与表单相同的、受列级 READ 权限约束的候选项，展示关联前后名称；整行删除快照中的关联字段也使用相同解析。字段名继续遵循已配置的字段标识，原值、新值和 `data_change_log` 存储不变；不可读取、被删除或请求失败时回退 `#ID`，字段本身脱敏时仍显示 `***`。名称是当前参考资料而非历史快照，界面明确提示。异步加载按请求代次防止切换角色时旧结果覆盖新结果。
- **验证**：前端生产构建、3 项名称解析单元测试通过；真实 API + jsdom 真实组件验证用户订单 2 的 `客户ID 2 → 1` 渲染为 `李四 → 张三`，审批日志和审批变更对比可见名称，无 READ 角色不泄露名称，保留 `null`、空字符串和脱敏语义。审批对比测试单据 106、107、108 及其流程/日志已按 ID / business_no 定向清理，未修改用户业务记录。

### r38：npm 弃用警告与依赖排查

- **来源**：`inflight`、`glob@7` 来自旧 Jest 覆盖率链；`glob@10` 来自 `test-exclude`；`prebuild-install` 来自 `sqlite3`；`nest-knexjs` 是未使用的直接依赖（现有数据库模块已直接使用 knex）。弃用警告本身不等于安装失败，也不等于全部漏洞已解决。
- **调整**：移除未使用的 `nest-knexjs`，升级同一主版本内的 Jest / ts-jest，消除 `inflight` 和 `glob@7`，并将 Jest 直接依赖中的多个 `glob@10` 更新为 `glob@13`；锁文件中同步升级同一主版本的 Nest 核心组件及若干可兼容的间接依赖。未强制跨主版本替换 `sqlite3`、`test-exclude` 或 `tar`。
- **仍需处理**：干净安装仍有 `prebuild-install@7.1.3` 和 `glob@10.5.0` 两条上游弃用警告；最终 `npm audit` 全部依赖为 35 项（1 low、27 moderate、6 high、1 critical），`--omit=dev` 为 1 项 high（`sqlite3 → tar@7.5.24`；公告涉及 tar 解包，是否可利用取决于具体使用场景）。不能将警告减少误称为安全问题全部解决；需后续评估上游修复或兼容性迁移。审计数量随公告变化。
- **验证**：Node 22 下后端构建、Jest 4 项及覆盖率命令通过，重启后真实 API 新建/提交/查询/审计通过，jsdom 挂载真实表单和日志进行只读验证；探针订单 109 及其流程、日志按 ID / business_no 精确清理。隔离目录标准 `npm ci` 首次因沙箱证书/网络无法下载 sqlite3 预编译包和 nodejs.org 头文件而失败；使用本机匹配头文件 `npm_config_nodedir=/usr/local` 后在隔离目录干净安装并执行 SQLite 内存查询通过。没有关闭 TLS 校验。README 已纠正 Node 版本要求。

### r39：按用户授权强制替换剩余弃用依赖

- 根因：`sqlite3@6 → prebuild-install@7` 和测试链 `test-exclude@7 → glob@10` 带来弃用警告。经用户允许跨主版本替换，运行时换成 Knex 支持的 `better-sqlite3@13.2.0`；仅对 `test-exclude` 下的 glob 覆盖为 13.x，未全局强制其他包。Node 最低版本提高到 22。
- 兼容处理：初始化多语句脚本改为同步 `exec`，连接在成功或失败时释放；连接保持旧驱动的外键检查关闭语义。数值传入审批文本 ID 时，新驱动可能写成 `110.0`，现写入前显式转字符串，并新增回归测试以保证按单据可查到审批日志。
- 验证：隔离空库初始化与真实 API 创建、提交、关联及审计通过；现有库重启后真实 API 探针验证创建、提交、审批实例按 ID 查询、审批日志、关联及审计通过，探针按 ID/business_no 清理。订单、明细、关联、审计、审批实例/任务/日志与测试前快照逐行对比一致。旧结构订单迁移及子表关联、SQL 脚本出错释放连接、事务提交和回滚均有测试；后端构建、Jest 8/8 与覆盖率通过；前端构建、单测 6/6、JSDOM 挂载真实表单及审计组件连接现有 API 只读验证通过。
- 安装与风险：隔离环境直接 `npm ci` 因沙箱无法下载 Node 头文件失败；指定 `npm_config_nodedir=/usr/local` 后干净安装、SQLite 查询通过，未出现本轮目标的弃用警告。当前环境 `npm audit --omit=dev` 为 0 项，全依赖仍有 34 项（1 low、27 moderate、5 high、1 critical），并非全部安全问题已解决。同步数据库调用可能阻塞事件循环；跨主版本 override 和其他自定义模块数据仍需目标环境回归，建议升级前备份。外键仍未强制校验，不应误认为本次启用了约束。

### r40：Windows 安装报错说明

用户报告 Windows Node 24 / npm 安装时 `node-gyp` 无法找到 Visual Studio，且 `node_modules` 清理遇到 EPERM。r39 未在 Windows 实机验证安装，之前对 Windows 环境的编译工具提示不够具体。当前 lockfile 安装路径可触发 better-sqlite3 的隐式构建检查，包内带预编译文件也不保证绕开工具检查；在 Linux 隔离环境 npm 11 重现该隐式构建及缺头文件失败。README 新增 Build Tools 的 C++ 工作负载、安装验证和仅限 node_modules 的占用处理说明。没有 Windows 实机，未声称此环境已验证。

### r41：优先 Windows 预编译安装，不要求安装 VS

- 根据用户要求，将 `better-sqlite3` 固定为 12.11.1，不回退业务功能和数据库；该版本先下载预编译模块，下载失败才回退编译。上游 release 列表中有 Windows x64 / Node 24 ABI 137 对应的预编译资产。能否直接安装还取决于用户访问 GitHub Releases 的网络；本沙箱不能下载 release-assets，无法在 Windows 实机验证，不承诺必然成功。重新出现 `prebuild-install@7` 弃用警告，属于该方案权衡。
- Linux 隔离 `npm ci` 因预编译下载受限，使用本地 Node 头文件走编译后通过；后端构建、Jest 8/8、覆盖率、空库初始化与真实 API 创建提交/查询/审计验证通过；现有库 API 及 JSDOM 真实组件只读通过。探针按 ID 和 business_no 清理，订单/明细/关联/审计与审批相关表和测试前快照逐行一致。生产依赖 audit 0，全依赖 27（1 low、20 moderate、5 high、1 critical）；安全问题并未全部解决。

### r42：未保存直接提交后的审批日志

- 根因：审批日志将 `save`（含草稿创建）与 `submit` 都归入首个流程的「发起提交」，同字段合并首个原值与最后新值，导致原有字段被显示为「新增 null → 提交值」，关联删除也可能被净变更过滤。
- 修复：按时间回放原始字段日志，但将 `save` 独立汇总为「单据保存记录」；`submit` 节点从保存后的真实运行值起算，仅显示实际提交变更。多个保存区间不混入首个流程，无法匹配流程的审批记录不猜归属；保留关联名称、脱敏、子行删除快照、节点净变更，并区分 null 与空字符串。本次只改展示，不修改日志存储、不补记历史初始值。
- 验证：前端构建、10 项前端单测通过；真实 API 创建探针后未保存直接提交，主表、明细、标签增删的审批日志按原值→新值正确呈现。JSDOM 挂载真实 DocumentView，实际修改表单、直接点击提交及确认、打开审批日志，验证备注和金额均为修改；另用最终组件只读检查现有单据。探针 113–115 的订单/明细/关联/审计及各自审批实例按 ID/business_no 精确清理；其余业务和审批相关表与清理前快照一致。

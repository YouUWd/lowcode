# Order 模块 SQL 初始化梳理与前端适配规划

> 范围：`lumina-server/sql/init_config.sql`、`init_business.sql` 两份 SQLite 初始化脚本，
> 以及 `lumina-vue` 中与 Order 模块相关的硬编码内容。
> 本文先梳理现状与问题，再给出 Order 模块的整体设计规划，最后列出本次已落地的修正与后续路线。

---

## 1. SQL 初始化文件现状梳理

### 1.1 双库职责

| 库 | 初始化脚本 | 职责 | 初始化入口 |
|---|---|---|---|
| `config.db` | `sql/init_config.sql` | 模块/表/字段元数据、关系、角色与列权限、审批流引擎表 | `DatabaseService.initializeDatabase()`，以 `module_meta` 表是否存在判断 |
| `business.db` | `sql/init_business.sql` | Order 演示业务数据 | 同上，以 `orders` 表是否存在判断 |

两份脚本只在“库未初始化”时整体执行（`connection.exec`），因此种子 INSERT 无需幂等；
但**存量库不会重放脚本**，结构演进必须配套运行时迁移（见 §4.1）。

### 1.2 业务库（Order 演示模型）

```mermaid
erDiagram
  orders ||--o{ order_items : "1:N (order_id)"
  customer_profiles ||--o{ orders : "1:N (customer_id)"
  orders ||--o{ order_tags : "1:N (order_id)"
  tags ||--o{ order_tags : "1:N (tag_id)"
```

| 表 | 模块角色 | 说明 |
|---|---|---|
| `orders` | MAIN 主表 | `module_table_meta.sort_order=1` 的绑定即主表 |
| `order_items` | SUB 从表 | 1:N，级联覆盖式保存 |
| `customer_profiles` | JOIN 参考表 | N:1，列表/表单只读回显 |
| `tags` | RELATION 右表 | N:M 多选绑定 |
| `order_tags` | N:M 中间表 | 双 1:N 指向 orders/tags，保存时全删全插 |

**外键策略**：业务表不声明物理 FK，关系唯一来源是 config 库 `relation`/`relation_field_meta`
（字段参与记录 + `1`/`N` 基数），级联一致性由 `EngineService` 事务保证。这是低代码平台的刻意设计，
本次予以保留并在脚本头部注释中显式说明。

### 1.3 配置库（元数据 + 权限 + 审批）

- 元数据链：`module_meta('Order') → module_table_meta(5 张表) → table_meta → field_meta(23 列)`；
  关系链：`relation(4 条) → relation_field_meta(8 条单侧记录)`。
- 权限：`role` + `field_permission` 位掩码（`1=UPDATE, 2=CREATE, 4=READ`）。
- 审批：`sys_approval_chain_config / instance / task / log` 四表 + Order 两级审批链种子
  （订单主管审批 `order_manager` → 财务审核 `finance_reviewer`）。

### 1.4 梳理发现的问题

| # | 问题 | 影响 |
|---|---|---|
| S1 | `role` 表只注册 `admin/editor/viewer`，审批链与前端使用的 `order_operator/order_manager/finance_reviewer` 未注册 | 角色名录与流程配置脱节，流程身份无法做数据鉴权 |
| S2 | 流程角色没有任何 `field_permission` 记录 | 经办人/审批人发起申请时无法查阅订单数据（“无任何可读字段”） |
| S3 | `field_meta` 缺少必填语义 | 前端只能硬编码 `order_no/name` 做必填校验 |
| S4 | 种子数据不一致：订单 3 `amount=800`，明细合计 `150*2+50=350` | 演示数据自相矛盾 |
| S5 | `orders.order_no`、`tags.name` 无唯一约束；`orders.customer_id/status` 无索引；`order_tags` 可重复插入同一 (order, tag) | 数据完整性与查询效率缺口 |
| F1 | 前端 API 基地址写死 `http://localhost:3001/api` | 无法部署/代理预览 |
| F2 | 数据中心默认模块写死 `'Order'` | 新模块无法自动成为入口 |
| F3 | 动态表单 N:M 候选项加载写死 `tableName === 'tags' ? 'order' : tableName`，且 `'order'`（小写）模块不存在 | 标签候选项永远加载失败（404），多对多绑定不可用 |
| F4 | 表单保存把整个 `formData` 原样提交：含系统列（`created_at=''`）、脱敏值 `'***'`、无写权限字段（如 editor 的 `amount`）、JOIN 表数据 | editor 编辑/新增明细必然被后端 400 拒绝；admin 会把 `created_at` 覆盖为空串 |
| F5 | 子表行新增/修改权限位判断用“主表单是否编辑态”，与后端“行是否有 id”口径不一致 | 编辑态新加子行的 CREATE 位校验错位 |
| F6 | 身份名录（角色/人员/映射/文案）在 `store/app.js`、`Header.vue`、`Designer.vue`、`Detail.vue`、`FlowNodes.vue` 重复硬编码 5 份 | 改一处漏四处，角色 code 与 SQL 种子易漂移 |
| F7 | 工作流“发起新申请”写死 `moduleId:'Order'、targetRecordId:'1'、payload:{order_no:'20240101001'}` | 只能对固定记录发起固定载荷的申请 |
| F8 | 列表金额/日期渲染写死 `amount/created_at/updated_at` 字段名；`DynamicTable` 用 `require()` 加载 store（Vite ESM 下静默失效） | 其他模块/字段无法复用；全局 loading 失效 |
| F9 | 工作流列表假分页（写死 1/2/3 按钮）；`Detail.vue` 存在未使用的 `simulatorRoles`、`Designer.vue` 引用未导入的 `GraduationCap` | UI 误导与潜在运行时错误 |

---

## 2. Order 模块设计规划（目标态）

### 2.1 分层原则

1. **元数据是唯一事实来源**：表关系、字段标签、必填语义、列权限全部落在 config 库；
   前端只消费 `/api/module/:id/meta` 等接口，不出现业务表名/字段名/模块 ID 的业务逻辑分支。
2. **业务库保持“纯数据”**：约束（UNIQUE/索引）在 DDL 兜底，引用一致性由引擎事务维护。
3. **角色统一注册**：数据角色与流程角色都进 `role` 表；流程角色默认全字段只读（4），
   写入必须走审批生效链路，而非数据中心 CRUD。
4. **防御式前端**：渲染按 `dataType`，必填按 `is_required`，可写性按位掩码，
   提交载荷只携带“当前场景可写且非脱敏”的业务字段。

### 2.2 元数据规划

- `field_meta` 增加 `is_required INTEGER NOT NULL DEFAULT 0`：
  对应物理表 `NOT NULL 且无默认值` 的业务列（`orders.order_no`、`order_items.product_name`、
  `customer_profiles.name`、`tags.name`）；`id`/外键/时间戳等系统列保持 0。
- `getModuleMeta` 字段 DTO 暴露 `required`，关系 DTO 暴露 `rightTableLabel`（取 `table_meta.display_name`），
  前端列头/表单/关联分组直接展示中文语义。

### 2.3 权限矩阵（种子即规划）

| 角色 | orders | order_items | customer_profiles | tags | order_tags | 定位 |
|---|---|---|---|---|---|---|
| `admin` | 7 | 7 | 7 | 7 | 7 | 全量读写 |
| `editor` | `order_no/customer_id/remark=7`，`amount=6`(读+增)，`status=5`(读+改)，系统列=4 | 业务列 7，系统列 4 | 4 只读 | `name=7` | 无（中间表由引擎维护） | 业务录入 |
| `viewer` | 4（`remark` 无记录→脱敏） | 4 | 4 | 4 | 4 | 只读演示脱敏 |
| `order_operator` / `order_manager` / `finance_reviewer` | 4 | 4 | 4 | 4 | 4 | 流程身份：可查阅上下文，不可直接写 |

### 2.4 审批流规划

- Order 演示链：`订单主管审批(order_manager) → 财务审核(finance_reviewer)`，`strict_reset` 回退策略。
- 发起申请改为**元数据驱动**：选模块 → 按 `mainTable` 拉取目标记录（流程角色只读权限即可）→
  选动作（UPDATE/DELETE/CUSTOM）→ 载荷携带记录快照（剔除 `***`）。
- 审批通过后由 `workflow.process.approved.Order` 事件交还业务系统回写（现有机制保留）。

### 2.5 API 契约（前端适配基线）

| 端点 | 用途 | 本次变化 |
|---|---|---|
| `GET /api/module/:id/meta` | 模块结构 | 字段新增 `required`；关系新增 `rightTableLabel/displayField`；子表新增语义标志 `isJunction/junctionFor/editable/detailFields`（平台标注，前端通用渲染，见 §3.2） |
| `POST /api/module/:id/query` | 列表/详情（X-Role 鉴权，嵌套返回） | 始终返回表的**真实数据结构**（配置列全集 + 按 READ 位脱敏），不附加任何合成字段 |
| `POST /api/module/:id/save` | 级联保存 | 不变；前端载荷改为权限感知构建 |
| `DELETE /api/module/:id/:id` | 级联删除 | 不变 |
| `GET /api/module/:id/relation/:rightTable/options` | **新增**：N:M 右表候选项全集（按角色脱敏） | 返回真实数据行；前端按元数据 `displayField` 读取显示列，不硬编码列名 |
| `GET /api/admin/permission/:moduleId/:roleCode` | 表单可写性掩码 | 不变 |
| `/api/workflow/*` | 审批流 | P0 落地：`config` GET/PUT、panorama DTO、任务鉴权；P2：发起人/审批人注册表校验；`GET /instances` 支持 `moduleId/targetEntity/targetRecordId` 过滤到具体单据（见 §3.6 / §3.8 / §3.9） |
| `GET /api/identity/users` / `roles` / `directory` | **P2 新增**：用户注册表名录 | 原始结构返回（无包装）；前端初始化加载，展示元数据按 code 叠加（见 §3.8） |
| `GET /api/workflow/changes/:businessNo` | **新增**：变更内容对比（修改前→修改后） | 按 `X-Role` 脱敏；以独立 patch 存储为准，返回逐字段 before/after/changed/drifted + 漂移字段（见 §3.10 / §3.11） |
| `GET /api/document/:moduleId/:recordId/versions` | **新增**：单据版本历史 | 每次审批通过生成新版本；含来源 APPROVAL/RESTORE、变更摘要（见 §3.11） |
| `GET /api/document/:moduleId/:recordId/versions/:n` | **新增**：版本详情 | 完整单据快照（主表+子表+关联）+ 关联 patch |
| `POST /api/document/:moduleId/:recordId/versions/:n/restore` | **新增**：还原历史版本 | 前向操作生成新版本（source=RESTORE），不破坏版本链 |

---

## 3. 本次已落地的修正

### 3.1 SQL 初始化脚本

- `init_business.sql`
  - `orders.order_no`、`tags.name` 增加 UNIQUE；`order_tags` 增加 `UNIQUE(order_id, tag_id)`；
    新增 `idx_orders_customer`、`idx_orders_status` 索引。（S5）
  - 订单 3 金额修正为 350.00，与明细合计一致；注释标注各单合计。（S4）
  - 头部补充 Order 模块五表角色与外键策略说明。
- `init_config.sql`
  - `field_meta` 新增 `is_required` 列并按 §2.2 种子。（S3）
  - `role` 注册三个流程角色；为其授予全字段只读 4。（S1、S2）
  - 头部补充配置库七层设计说明；`module_table_meta` 注释明确 sort_order=1 即主表。

### 3.2 后端（最小配套）

- `modules.service.ts`：字段 DTO 暴露 `required`；关系 DTO 暴露 `rightTableLabel`。
- **平台职责收口：语义配置化 + 忠实返回真实数据结构**（订单标签表明细抽屉修复的最终形态）。
  起因是抽屉按命名约定过滤 `id/*_id/时间戳` 后中间表一列不剩、看似无数据；
  按用户要求保留抽屉，并把「语义判断」从前端收回平台层；同时明确**数据契约边界**：
  查询只返回表的真实结构，不掺合成字段（曾尝试附加 `<fk>_label` 显示名，
  因污染真实数据结构已移除）：
  1. **元数据语义标注**（`modules.service.getModuleMeta`）：子表 DTO 新增
     `isJunction/junctionFor/editable/detailFields`——普通 1:N 子表 `editable=true`、
     `detailFields=业务列`；N:M 中间表 `editable=false`、`detailFields=全部字段`。
     关系 DTO 新增 `displayField`（平台约定：第一个 STRING 型业务列，无则回退 id），
     前端据此从**真实数据行**读取候选项/关联标签。
  2. **查询忠实返回真实数据**（`engine.service`）：列表/详情/候选项均返回配置列全集，
     按角色 READ 位脱敏（无权限列显示 `***`），不附加 `_label`/`label` 等合成字段。
     中间表明细即 `id/order_id/tag_id` 真实关联行，抽屉完整罗列。
  3. **前端通用渲染**：`DynamicForm.editableSubTables` 由平台 `editable` 标志驱动
     （不再自行推断中间表）；候选项/标签列显示 `opt[rel.displayField]`、`tag[rel.displayField]`；
     `DynamicTable` 抽屉列由 `sub.detailFields` 决定，单元格直接渲染真实列值，
     中间表抽屉头标注「N:M 中间表 · 只读」。写入仍统一走关系多选，避免对中间表双重写入。
- `engine.service.ts` / `engine.controller.ts`：新增 `getRelationOptions`
  （`GET /module/:id/relation/:rightTable/options`，按角色列权限脱敏，上限 200 条）。
- `database.service.ts`：新增两个幂等迁移，保证**存量库**与新建库行为一致：
  - `ensureFieldRequiredColumn()`：补 `is_required` 列，并按业务库 `PRAGMA table_info`
    （NOT NULL、无默认值、非主键、非 `*_id`）回填必填标记；
  - `ensureWorkflowRoles()`：补注册流程角色并授予只读 4。

### 3.3 前端（lumina-vue）

| 文件 | 修正 |
|---|---|
| `api/client.js` | 基地址改为 `import.meta.env.VITE_API_BASE \|\| '/api'`（F1） |
| `vite.config.js` | `host 0.0.0.0` + `allowedHosts` + `/api` 代理到后端（`VITE_PROXY_TARGET` 可覆盖）；新增 `.env.example` |
| `api/dataEngine.js` | 新增 `getRelationOptions()` |
| `config/identity.js` | **新增**：角色/人员名录、人员↔角色映射、文案/短码查找的唯一来源，code 与 SQL `role` 种子对齐（F6） |
| `store/app.js` | 映射表改为从 identity 转发导出 |
| `components/layout/Header.vue` | 四份名录改为引用 identity |
| `views/workflow/Designer.vue` | 名录/默认审批对象常量化；补导入 `GraduationCap`（F6、F9） |
| `views/workflow/Detail.vue` | 删除死代码 `simulatorRoles`；角色/人员文案改用 identity 查找（F6、F9） |
| `views/workflow/components/FlowNodes.vue` | 短码/文案改用 identity 查找 |
| `views/data/index.vue` | 默认模块改为模块列表首项，空态守护（F2） |
| `components/lowcode/DynamicForm.vue` | 必填改 `field.required`；textarea 用通用长文本命名约定；候选项走新接口（F3）；保存载荷权限感知构建 + 必填校验 + 数值归一化（F4）；子行权限位按“行是否有 id”判定（F5）；只读角色禁止提交；分组标题用元数据中文标签；`editableSubTables` 由平台 `editable` 标志驱动（中间表不渲染网格/不校验/不提交，写入走标签多选）；候选项按 `rel.displayField` 读取真实列显示 |
| `components/lowcode/DynamicTable.vue` | 金额/日期按 `dataType` 渲染；状态徽标进入主列表；修复 `require()`→ESM import；切换模块重置排序；关联列头用 `rightTableLabel`（F8）；关联标签用 `rel.displayField`；抽屉列由平台 `detailFields` 决定（兼容旧元数据回退），单元格直接渲染真实列值，中间表抽屉标注「N:M 中间表 · 只读」 |
| `views/workflow/index.vue` | “发起新申请”改为元数据驱动对话框（模块/记录/动作/事由），移除假分页（F7、F9） |
| `views/modules/Config.vue`、`components/AggregationSetup.vue` | HR 示例占位文案改为 Order 语境 |
| `views/modules/Permissions.vue` | 删除未使用的硬编码角色列表 |

### 3.4 保存载荷契约（修正后）

```jsonc
// POST /api/module/Order/save  { data: ... }（editor 编辑场景示例）
{
  "orders": { "id": 1, "order_no": "20240101001", "customer_id": 1, "remark": "首单客户" },
  // amount(6=读+增) 编辑态无 UPDATE 位 → 不提交；status(5) 仅编辑态提交；
  // created_at/updated_at 系统列一律不提交；'***' 脱敏值一律不提交
  "order_items": [
    { "id": 1, "product_name": "鼠标", "qty": 1, "price": 500 },
    { "product_name": "新商品", "qty": 2, "price": 99 }   // 新行无 id → 按 CREATE 位校验
  ],
  "tags": [{ "id": 1 }, { "id": 4 }]                      // N:M 仅提交 id
  // customer_profiles(JOIN) 数据不提交
}
```

### 3.5 旧 HR / `sys_permission_config` 链路清理（已执行）

旧引擎（MySQL/HR 语境）遗留的权限节点与动态查询链路已整体移除，运行时只保留
`field_permission` 位掩码权限与 `module_meta` ER 元数据两条主线：

**后端（lumina-server）**

- `EngineService`：删除 `executeDynamicQuery` 及其配套（`sys_module_field` 映射读取、
  HR 字典翻译 `EMP_STATUS`/`evalDictMap`、BFF 视图转换、`QueryOptions` 等接口），
  仅保留 `executeQueryPayload / saveModuleRecord / deleteModuleRecord / getRelationOptions`。
- `EngineController`：删除旧 `GET /api/query/:moduleId`（分页参数拼接旧引擎）。
- `PermissionsService`：删除全部 `sys_permission_config` 权限节点方法
  （`getModulePermissions/setModulePermissions/getDetailedPermissions/logDetailedPermissions`
  及行级过滤/脱敏辅助），仅保留位掩码 CLS 方法与 `field_permission` 管理方法。
- `PermissionsController`（`/api/permissions/module/*`）整个删除，`permissions.module.ts`
  只注册 `FieldPermissionsController`（`/api/admin/permission/*`，Permissions.vue 在用）。
- `ModulesService/Controller`：删除 `getModuleConfig`（entities/mappings 旧结构）、
  `ModuleConfig/EntityRelation/Mapping` 旧类型与字段映射空操作接口
  （`GET/POST/PUT/DELETE :id/fields*`、`GET :id/entities` 等）；保留模块注册 CRUD、
  物理表绑定（含 `syncEntities`）与 `relations/infer`；新增轻量 `getModuleById` 供存在性校验。

**前端（lumina-vue）**

- 删除死文件：`store/permissions.js`、`components/AggregationSetup.vue`、
  `components/PermissionMatrix.vue`（均无存活引用）。
- `api/permissions.js`：仅保留 `getGlobalPermissions / updateGlobalPermissions`。
- `api/modules.js`：删除 `getById / addField / deleteField` 旧映射方法。
- `store/modules.js`：删除 `currentConfig` entities/mappings 缓存与相关 action，
  仅保留模块列表 + `activeModule`；配置页结构设计统一走 `dataEngineApi.getModuleMeta`。
- `store/index.js`：`updateView` 不再触发 `fetchConfig/fetchDetailedPermissions`，
  只协调视图状态、当前模块与流程实例列表。

**资料归档**

- `doc/database/`（`hr_manage*.sql`、MySQL 版 `init.sql`、`sys_approval_chain*` 旧表）
  整体移至 `doc/legacy/database/`，附 `doc/legacy/README.md` 说明存档性质与事实来源；
  `database.service.ts` 初始化注释同步指向 `sql/init_*.sql`。

### 3.6 工作流引擎落地（P0，已执行）

此前设计器可配置「多选角色/人员 + 或签/会签 + 并行分支」，但引擎几乎不消费这些配置
（每节点仅 1 条任务、无审批人、无 OR/AND 判定、无任务鉴权、全景 DTO 缺字段、回退硬编码 `b2`）。
本次让引擎真正按配置执行：

**Schema 与迁移**
- `sys_approval_chain_config` 增 `approver_type`(role/user)、`approvers`(JSON `{roles,users}`)、
  `approve_mode`(OR/AND)；`sys_approval_task` 增 `assignee`、`assignee_type`。
- `init_config.sql` 种子与 `database.service.ensureWorkflowApprovalConfig()` 幂等迁移同步：
  存量库自动补列，并按既有 `role_target` 回填单角色或签配置。

**配置 API（设计器读写）**
- `GET /api/workflow/config/:moduleId`：按链表序返回前端节点结构（含 branches）。
- `PUT /api/workflow/config/:moduleId`：整体替换 + 重新串链（up_id/next_id），含节点/分支
  指派与模式校验；**存在审批中实例时拒绝修改**，避免运行中流程节点引用悬空。
- `Designer.vue` 接入：`onMounted` 加载当前模块配置、`发布流程` 真实保存（替换 alert 桩），
  头部展示作用模块标识。

**引擎执行**
- `generateTasksForNode`：按审批人配置**逐角色/逐人员**生成任务（user_task 一组、
  parallel_group 每分支一组），任务落 `assignee/assignee_type`。
- `handlePass`：或签 OR 任意一人通过即完成并作废组内其余待办；会签 AND 须组内全部通过；
  并行组按各分支模式汇聚（Fork-Join），全部分支完成才推进。
- `handleTask`：**任务鉴权**——操作者须匹配任务指派对象（人员 id 或角色 code，经
  `normalizeOperator` 归一化），管理员放行；非指派身份返回 403。
- ~~人员↔角色映射为临时桥接常量（与前端 `identity.js` 对齐），待 P2 用户注册表落地后改库加载。~~
  → P2 已落地：桥接常量删除，映射改由 `sys_user` 注册表实时加载，见 §3.8。

**全景 DTO 对齐 / 去硬编码**
- panorama `nodes` 增 `approverType/roles/users/approveMode`，`tasks` 增 `assignee/assigneeType`，
  与 `Detail.vue`/`FlowNodes.vue` 契约一致；`Detail.hasPermission` 优先按任务指派对象精确匹配。
- `mockDataChange` 靶向回退改为按并行组配置选取目标分支（可传 `branchId`，缺省末分支），
  按审批人配置重生成任务，移除 `b2` 硬编码与「财务」专属文案。

### 3.7 N:M 中间表写入鉴权（P1，已执行）

此前 `saveModuleRecord` 的关系级联对中间表「全删全插」**无任何权限校验**：只读角色
（viewer / 流程角色）只要发送 `tags` 载荷即可重写订单标签，绕过 `field_permission`。
本次在关系级联前收口鉴权（`engine.service.canModifyRelation` + 关系循环）：

- **关联修改权**：管理员放行；否则须满足其一——
  1. 中间表外键列具备写权限（`order_tags.order_id/tag_id` 同时含 CREATE+UPDATE，显式配置路径）；
  2. 主表具备写能力（模块级回退：能编辑主记录即可维护其关联）。
  中间表是引擎维护的关系管道，业务角色（如 editor）经主表编辑权间接获得关联维护权；
  只读角色两条路径均不满足 → 400 拒绝。
- **右表可读**：不能关联不可见的记录（按 `rel.displayField` 的 READ 位判定）。
- **引用完整性**：目标 id 必须真实存在于右表（业务库无物理外键，引擎兜底），无效 id → 400。
- 校验失败在事务内抛出 → 整体回滚，中间表不被部分修改。

> 兼容演示：editor 有 orders 写权 + tags.name 可读 → 正常维护标签；viewer/流程角色只读 → 拒绝。
> 既有 E2E（editor 级联保存/新建带标签）不受影响。

### 3.8 用户注册表 / 真实身份加载（P2，已执行）

**目标**：把 P0 的「临时身份桥接」换成以数据库为事实来源的用户注册表，前端身份名录改接口加载。

**注册表（配置库 `sys_user`）**
- 新表：`code`(唯一)/`name`/`role_code`/`avatar_text`/`description`/`is_system`/时间戳；
  种子 6 人：`admin_sys→admin`、`order_editor→editor`、`order_viewer→viewer`、
  `order_operator→order_operator`、`order_manager_user→order_manager`、`finance_reviewer_user→finance_reviewer`。
- 角色种子名称同步为「系统管理员 / 订单编辑员 / 订单查看员」（+3 个流程角色不变）。
- 存量库迁移：`ensureUserRegistry()` 启动时检测 `sys_user` 缺失则建表、空表则补种子（幂等，
  不改动既有角色行与业务数据）；全新库由 `init_config.sql` 直接建表 seeding。

**后端 IdentityModule（`src/identity/`）**
- `GET /api/identity/users` / `roles` / `directory`：名录查询（原始结构返回，无包装）。
- `getUserRoleMap` / `getRoleUserMap` / `normalizeOperator`：人员↔角色映射与操作者归一化，
  供工作流鉴权复用；**支持传入事务** —— SQLite 单连接池下，事务内查询必须复用 `trx` 连接，
  否则连接池死锁（`KnexTimeoutError`），已在 `handleTask → isTaskAuthorized → normalizeOperator`
  全链路透传。
- `workflow.service.ts`：删除 `WORKFLOW_USER_ROLE` / `WORKFLOW_ROLE_USER` 桥接常量，
  `isTaskAuthorized` 改 async 库加载；鉴权语义不变（指派对象匹配 / 管理员放行 / 403）。

**前端（lumina-vue）**
- `src/api/identity.js`：名录接口封装；`App.vue` 初始化时 `loadIdentity()`。
- `src/config/identity.js` 重写为**响应式名录**：数据（人员/角色的存在、名称、归属）来自
  `/api/identity/directory`，原地更新导出数组与 4 张映射表，Header/设计器/流程节点透明刷新；
  图标/配色/角色短码/分组等**展示元数据保留前端**按 code 叠加；接口失败回退内置种子，首屏不空白。

**整体 review 收口（查漏补缺）**
- **发起人校验**：`startProcess` 校验 `submitterId` 已在注册表登记（人员 code 或角色 code），
  未登记 → 400「发起人 … 未在用户注册表中登记」。
- **审批人校验**：`saveConfig` 校验节点/并行分支引用的角色与人员 code 均存在于 `role` / `sys_user`，
  未登记 → 400，避免生成无人可处理的任务（校验在事务内、删旧配置之前）。
- **管理员放行按角色归属**：`isTaskAuthorized` 先 `normalizeOperator` 再判 `role === 'admin'`，
  不再硬编码 `admin`/`admin_sys` 两个 code——新增任何归属 admin 角色的人员自动获得放行；
  前端 `Detail.hasPermission` 同步改为按 `workflowUserToRoleMap` 判定。
- **存量库角色名同步**：`ensureUserRegistry` 启动时把 6 个种子角色的显示名同步到最新
  （旧库 管理员/编辑员/查看员 → 系统管理员/订单编辑员/订单查看员），保证接口名录跨迁移一致。
- **前端细节**：文案查找（`getRoleLabel/getUserLabel/getRoleCode`）改用全量名录而非分组子集，
  自定义角色/人员也能正确显示；Header 头像优先 `avatarText`；设计器默认模板节点名通用化
  （审批节点 1/2，不再绑定 Order 业务文案）。

### 3.9 单据页风格统一 + 审批链同页展示（已执行）

**问题**：① 数据中心单据（编辑/新建）页是一个窄居中带框卡片（`max-w-4xl mx-auto`），与通栏列表页风格不一致；
② 审批链只在独立的审批中心展示，与具体单据脱钩。

**风格统一**
- `DynamicForm` 外壳去掉 `max-w-4xl mx-auto` 窄居中限制，改为 `w-full`，卡片表面处理与列表页完全一致。
- 单据页重构为通栏双栏布局（`xl:grid-cols-3`）：左侧 2/3 单据信息，右侧 1/3 审批流程面板；窄屏自动堆叠。

**审批链同页（业务不脱钩）**
- 后端 `GET /api/workflow/instances` 增加 `moduleId/targetEntity/targetRecordId` 查询过滤，
  DTO 补充 `moduleId/targetRecordId`；无参调用保持兼容（审批中心列表不受影响）。
- 新增 `components/workflow/RecordApprovalPanel.vue`，按当前单据加载审批链：
  - 无实例 → 就地发起审批（动作类型 + 事由；载荷为当前记录快照剔除脱敏值，与审批中心发起一致）；
  - 有实例 → 审批链时间线（节点/并行分支、状态、审批人名录取自 identity、或签/会签），
    多实例可切换；待办任务按当前工作流身份判定办理权限（与审批中心 Detail 同一规则），可就地同意/驳回；
  - 「查看完整流程」跳转审批中心控制台；身份切换（refreshTrigger）自动刷新。
- 新建单据未保存时提示「保存单据后即可发起审批」。

### 3.10 变更内容可见：提案 → 对比 → 审批 → 回写（已执行）

**问题**：审批人看不到「修改了什么」。原流程是「先保存后审批」，payload 虽存了快照但前端从未展示，
且无修改前基线、审批通过后也无业务回写（`finalizeProcess` 仅广播事件、无监听），变更内容对审批人完全不可见。

**模型升级：提案 → 审批 → 回写**
- **基线捕获**：`startProcess` 在开启配置事务**前**快照当前业务记录存入新增 `sys_approval_instance.baseline` 列
  （`ensureApprovalBaseline` 幂等迁移）。事务前执行是因为引擎读配置库元数据/权限走独立连接，
  事务内调用会耗尽 SQLite 单连接池死锁。
- **提案提交**：`DynamicForm` 编辑态新增「提交变更审批」按钮，将当前编辑值（权限感知载荷）作为提案
  发起 UPDATE 流程，**不直接落库**；数据中心页编排发起并刷新审批面板。原「验证并保存」直接保存路径保留。
- **变更对比 API**：`GET /api/workflow/changes/:businessNo`（`X-Role` 脱敏）。引擎 `getChangeSet` 按元数据
  逐字段组装 `before`(基线)/`after`(提案)/`changed`/`drifted`/`masked`，排除系统列（id/created_at/updated_at）；
  `drifted` 检测审批期间业务数据漂移（当前值 ≠ 提案值），与靶向回退机制呼应。
- **审批通过回写**：`handleTask` 在配置事务**提交后**调用 `applyApprovedWriteback`，对 UPDATE 且携带载荷的
  实例以 admin 身份 `saveModuleRecord` 落库（引擎按元数据字段过滤、系统列忽略）；回写失败不阻断审批生效。
  提交后执行同样为避免引擎读配置库死锁。

**前端展示**
- 新增 `ChangeDiff.vue`：变更摘要（N 项变更/无变更）、漂移预警横幅、逐字段「修改前 → 修改后」对比表
  （变更行高亮、旧值删除线/新值加粗、脱敏 `***`），变更字段优先排序。
- 同页嵌入两处：数据中心单据审批面板（事由下方）与审批中心 Detail 右栏顶部（任务调度台之前），
  审批人先看清改了什么再办理；脱敏角色取当前身份映射的数据角色。

### 3.11 独立变更存储 + 单据版本化（已执行）

**诉求**：变更详情应有独立存储，作为 **patch** 在审批通过后应用到单据；并引入**版本**概念，
每次审批通过生成新版本，支持还原历史版本数据。

**独立变更存储 `sys_change_patch`**
- 结构化 field-level patch：`[{field, label, before, after}]`（仅业务字段差异，排除系统列）+ 基线快照；
  状态机 `PENDING → APPLIED`，记录 `version_id/applied_at`。
- `startProcess` 事务前 `preparePatch`（读元数据计算 delta，避免事务内读配置库死锁），
  事务内 `savePatch` 与实例原子落库。变更对比 `getChangeSet` 改以 patch 存储为准
  （由 baseline + patch 重建提案值，委托引擎脱敏/漂移检测），兼容无 patch 的历史实例。

**审批通过应用 patch + 生成版本 `sys_document_version`**
- `applyApprovedChange`（配置事务提交后）：仅将 patch 中的变更字段落库（无变更则跳过写入），
  随后捕获**完整单据快照**（主表 + 子表 + 关联，admin 视角）生成新版本：
  `version_no` 单据内递增、`source=APPROVAL`、关联 `business_no/patch_id`、变更摘要、操作人。
- **每次审批通过生成一个新版本**（含确认性审批），patch 标记 APPLIED 并回填 version_id。

**版本历史与还原**
- `GET /document/:moduleId/:recordId/versions`（列表）、`/versions/:n`（完整快照 + patch）。
- `POST /versions/:n/restore`：**前向操作**——将历史快照（剥离系统列、保留 id）经引擎级联保存
  （主表+子表+关联一并还原），生成新版本 `source=RESTORE`、摘要「还原自 v{n}」，**不破坏版本链**。
- 迁移 `ensureChangeVersionTables` 幂等建表；SQL schema 同步。

**前端**
- `api/version.js` + `VersionHistory.vue`：版本时间线（当前版本标记、审批/还原来源徽章、变更摘要、操作人/时间），
  快照查看弹窗（主表逐字段 + 子表/关联行数），还原确认；接入单据页右栏（审批面板下方）。
- 还原后 `formKey++` 强制表单重载展示还原数据，`refreshTrigger++` 刷新审批面板。

---

## 4. 验证（已执行）

- 后端 `nest build` 通过；前端 `vite build` 通过；所有改动组件经 Vite dev server 转换无错误。
- **全新初始化路径**（删除 `data/` 后启动）：
  - `GET /module/Order/meta`：`order_no/product_name/name` 返回 `required:true`，关系带 `rightTableLabel: 标签表`。
  - `GET /module/Order/relation/tags/options`：viewer / editor / order_manager 均返回 5 个标签。
  - 三条种子订单 `amount` 与明细合计全部一致（1500.00 / 3200.50 / 350.00）。
  - viewer 查询 `remark` 全部脱敏为 `***`；`order_operator` 可正常查询订单（只读）。
  - 旧式全量载荷（含 `amount`/`created_at`）以 editor 提交 → 后端 400「字段 [amount] 不允许修改」，
    证明前端载荷构建修正的必要性；修正后的权限感知载荷：editor 编辑订单 1（改明细 + 新增明细行 + 同步标签）
    与新建订单均保存成功，`created_at` 保持不变。
  - 工作流全链路：`order_operator` 发起（任选记录）→ `order_manager` PASS → `finance_reviewer` PASS →
    实例 `macroStatus=99`，两节点均 PASSED；级联删除测试记录成功。
- **存量库迁移路径**（模拟旧库：删除 `is_required` 列与三个流程角色后重启）：
  - 启动日志出现「field_meta 已补充 is_required 列」，必填标记按业务库 schema 自动回填；
  - 流程角色与其全字段只读权限自动补齐，`finance_reviewer` 查询恢复正常。
- **工作流引擎 P0 专项**（`/tmp/verify-p0.mjs`，24 项全过）：
  - 配置保存/加载 round-trip、空角色校验 400；会签节点逐角色生成 2 任务、带 assignee；
  - 会签 AND：一人通过不推进、全过才推进；非指派身份处理任务 403；
  - 或签 OR：一人通过即完结、其余任务 INVALIDATED；
  - 并行组 Fork-Join：分支或签 + 分支会签，全分支汇聚才推进（99）；
  - 靶向回退通用化：缺省取末分支重生成 PENDING、保留其他分支 PASS、日志含目标分支名；
  - 审批中实例存在时改配置被拒 400。
  - 既有 E2E `/tmp/verify.mjs` 仍 10/10；**迁移路径**（删除新列退化为旧 schema 后重启）
    自动补列并按 `role_target` 回填，Order 流程仍正常终审通过（99）。
- **N:M 中间表写入鉴权 P1 专项**（`/tmp/verify-p1.mjs`，14 项全过）：
  - editor（主表写权 + tags 可读）修改/清空/新建带关联均成功并落库；
  - viewer、order_manager（只读）修改/清空关联均 400，且事务回滚后中间表不变；
  - editor 关联无效 id 999 → 400（引用完整性），回滚后不变；admin 不受限。
  - 既有 E2E `/tmp/verify.mjs` 仍 10/10（editor 级联保存/新建带标签正常）。
- **用户注册表 P2 专项**（`/tmp/verify-p2.mjs`，27 项全过）：
  - 名录接口：6 用户 / 6 角色、字段完整、`is_system` 标记、用户 `roleCode` 与角色表外键一致、
    映射与种子一致；角色名称更新生效。
  - 工作流鉴权走真实库：人员 code 经 `sys_user` 映射处理成功；角色 code 归一化为首个人员；
    无关人员 / 未注册身份处理或驳回均 403（文案一致）；管理员（`admin`/`admin_sys`）放行；
    通过链路 99、驳回链路 −99。
  - **注册表收口校验**：未登记发起人 → 400；配置含未登记角色/人员（含并行分支）→ 400；
    已登记审批人配置保存成功。临时注册额外 admin 角色人员 → 按角色归属自动放行处理任务，
    名录接口实时反映新增人员（验证后清理）。
  - **存量库迁移**：删除 `sys_user` 表 + 角色名退回旧称（管理员/编辑员/查看员）模拟旧库后重启 →
    自动建表补种子（6 人）、角色名同步为最新，既有审批实例全部保留；
    全流程后名录仍 6/6（幂等，无重复种子）。
  - 回归：E2E 10/10、P0 24/24、P1 14/14 全过（桥接常量删除后行为不变）。
- **单据页审批链同页**（`/tmp/probe-panel.mjs`，7 项全过）：
  - 初始按单据过滤实例为空；单据详情快照可取（7 字段）；以快照载荷就地发起成功；
  - 过滤精确命中该单据（DTO 含 `moduleId/targetRecordId`），其他单据不受影响；
  - 就地办理两级审批后过滤实例 `macroStatus=99`；无参实例列表保持兼容。
  - 回归：E2E 10/10、P0 24/24、P1 14/14、P2 27/27 全过；前后端构建 0 错误，
    新组件与单据页经 Vite dev server 转换无错误。
- **变更内容可见闭环**（`/tmp/probe-changes.mjs`，7 项全过）：
  - 提案发起后审批期间业务数据**不变**（amount 仍原值）；变更对比 `changedCount=2`、
    `amount 1500→9999.99 changed=true`、`hasBaseline=true`；
  - viewer 视角 remark 前后值均 `***`（脱敏生效）；
  - 两级审批通过后提案**回写生效**（amount=9999.99、remark 更新）；
  - 审批期间直接改库 → 漂移字段精确为 `["amount"]`（系统列 updated_at 已排除）。
  - 死锁修复验证：基线捕获（事务前）与回写（提交后）均不再触发 `KnexTimeoutError`；
    P0 假模块（无 meta）基线捕获失败优雅降级、不影响流转。
  - 回归：E2E 10/10、P0 24/24、P1 14/14、P2 27/27 全过（回写不破坏既有断言）；
    前后端构建 0 错误，ChangeDiff 等组件经 Vite 转换无错误。
- **独立 patch 存储 + 版本化 + 还原**（`/tmp/probe-version.mjs`、`/tmp/probe-restore2.mjs`，全过）：
  - 提案发起 → `sys_change_patch` 独立落库（patchId/patchStatus=PENDING/changedCount）；
  - 审批通过 → patch 应用（amount 1500→8888.88）+ 生成 v1（source=APPROVAL，摘要「金额: 1500 → 8888.88」），
    快照含子表 order_items（2 行）；二次审批生成 v2；
  - 还原 v1 → 前向生成 v3（source=RESTORE），版本链 v3(RESTORE)→v2(APPROVAL)→v1(APPROVAL) 完整保留；
  - 跨金额变更还原：v1=1111、v2=2222 → 还原 v1 → amount 回到 1111（金额可还原），子表保留。
  - **存量库迁移**：删除两张新表后重启 → 自动重建，13 个审批实例保留。
  - 回归：E2E 10/10、P0 24/24、P1 14/14、P2 27/27 全过；前后端构建 0 错误，VersionHistory 经 Vite 转换无错误。

> 本地重建演示数据：`DB_REBUILD_ON_START=true npm run start:dev`（会删除两份库文件，谨慎使用）。
> 开发联调：`lumina-server` 先启动（3001），`lumina-vue` 执行 `npm run dev`（5173，`/api` 自动代理）。

---

## 5. 后续路线（本次未实施）

| 阶段 | 事项 | 说明 |
|---|---|---|
| ~~P0~~ | ~~工作流引擎落地~~ | ✅ 已完成，见 §3.6：配置读写 API + 设计器接入、逐审批人任务、或签/会签执行、任务鉴权、全景 DTO 对齐、去 `b2` 硬编码 |
| ~~P2~~ | ~~用户注册表~~ | ✅ 已完成，见 §3.8：`sys_user` 注册表 + IdentityModule 名录接口，工作流鉴权与前端身份名录均改真实库加载（认证/登录仍为模拟切换，接入真实认证属后续增强） |
| ~~P1~~ | ~~N:M 中间表写入鉴权~~ | ✅ 已完成，见 §3.7：关联修改权（中间表写权限 或 主表写能力）+ 右表可读 + 引用完整性，事务回滚兜底 |
| P3 | 数据源路由 | `datasource_meta` 已注册 SQLITE 数据源，但连接仍固定两份 SQLite；按数据源动态建连后可支持多模块多库 |
| ~~P3~~ | ~~遗留清理~~ | ✅ 已完成，见 §3.5：旧链路代码全部移除，MySQL/HR 设计资料归档至 `doc/legacy/` |
| P3 | 测试覆盖 | 为 engine 保存/查询/权限位与 workflow 流转补充 Jest 单测（当前仓库无测试） |

# Lumina Backend Server

<div align="center">

![NestJS](https://img.shields.io/badge/NestJS-11.0.1-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7.3-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-File--backed-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![Knex.js](https://img.shields.io/badge/Knex.js-3.2.9-orange?style=for-the-badge)

**企业级低代码平台后端服务 - 动态查询引擎 + 列级权限控制**

[功能特性](#功能特性) • [快速开始](#快速开始) • [API 文档](#api-文档) • [架构设计](#架构设计) • [开发指南](#开发指南)

</div>

---

## 📋 目录

- [项目简介](#项目简介)
- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [API 文档](#api-文档)
- [架构设计](#架构设计)
- [数据库设计](#数据库设计)
- [权限系统](#权限系统)
- [开发指南](#开发指南)
- [测试](#测试)
- [部署](#部署)
- [常见问题](#常见问题)

---

## 🎯 项目简介

Lumina Backend 是一个基于 NestJS 的企业级低代码平台后端服务，提供动态查询引擎和细粒度的列级权限控制。系统支持通过 JSON 配置动态生成 SQL 查询，并在 Backend 和 Frontend 两层进行数据转换，实现灵活的数据聚合和展示。

### 核心能力

- 🔍 **动态查询引擎** - 通过 JSON 配置生成复杂 SQL 查询
- 🔒 **列级权限控制** - 细粒度的字段级访问控制 (CLS)
- 🔄 **混合计算架构** - Backend 下推 + Frontend 上拉
- 📊 **示例业务模块** - 当前初始化脚本提供订单、客户、明细和标签演示数据
- 🚀 **高性能缓存** - 内存缓存 + 数据库持久化
- 🛡️ **类型安全** - 完整的 TypeScript 类型定义

---

## ✨ 功能特性

### 1. 动态查询引擎

```typescript
// 通过模块 ID 自动生成查询
GET /api/query/order

// 自动处理:
// ✓ 多表 JOIN
// ✓ 字段映射
// ✓ 数据转换
// ✓ 权限过滤
```

### 2. 列级权限控制 (CLS)

```typescript
// 权限节点格式: {entity}.{fieldName}.{operationType}
"orders.order_no.READ"
"orders.amount.READ"

// 默认拒绝策略 (Whitelist)
// 只有显式授权的字段才能访问
```

### 3. 数据转换函数

| 函数 | 用途 | 示例 |
|------|------|------|
| `CONCAT` | 字符串拼接 | `CONCAT(first_name, ' ', last_name)` |
| `DICT_MAP` | 字典映射 | `DICT_MAP('EMP_STATUS', status)` |
| `MASK_SENSITIVE` | 敏感数据脱敏 | `MASK_SENSITIVE(id_card, 'ALL')` |
| `ASSEMBLE_FRACTION` | 分数格式化 | `ASSEMBLE_FRACTION(50, 100)` → "50 / 100" |
| `ASSEMBLE_PERF_SUMMARY` | 绩效汇总 | `ASSEMBLE_PERF_SUMMARY(95, 'A')` → "95 (A)" |

### 4. 示例业务数据

当前 SQL 初始化脚本提供订单、客户档案、订单明细、标签及关联数据，模块和数据表定义见 `sql/init_config.sql`、`sql/init_business.sql`。

---

## 🛠️ 技术栈

### 核心框架
- **NestJS 11.0.1** - 渐进式 Node.js 框架
- **TypeScript 5.7.3** - 类型安全的 JavaScript 超集
- **Knex.js 3.2.9** - SQL 查询构建器
- **better-sqlite3 13.x** - SQLite 驱动（准确版本以 `package.json` 和 lockfile 为准）

### 开发工具
- **ESLint** - 代码质量检查
- **Prettier** - 代码格式化
- **Jest** - 单元测试框架
- **Supertest** - API 集成测试

---

## 🚀 快速开始

### 环境要求

- Node.js 22 或更高版本；推荐 Node.js 22 / 24 LTS。`better-sqlite3@13` 要求 Node.js >=22。
- npm >= 9.0.0

### 安装依赖

```bash
npm ci
```

`better-sqlite3` 是原生模块。当前 npm 包在安装时可能需要 Python、C/C++ 编译器和与 Node 版本匹配的开发头文件；预编译可用性取决于平台和安装方式。受限网络如本机已有匹配头文件，可设置 `npm_config_nodedir` 指向其安装前缀再执行 `npm ci`，不要关闭 TLS 验证。驱动是同步的，长 SQL 查询可能阻塞 Node 事件循环，需要在目标环境评估负载。

#### Windows 安装失败：找不到 Visual Studio

如果出现 `node-gyp ERR! find VS`，且最后提示 `Could not find any Visual Studio installation to use`，请安装 [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)，在安装器中勾选 **使用 C++ 的桌面开发**，并确认包含 MSVC x64/x86 编译工具和 Windows SDK。也可使用包含该工作负载的完整 Visual Studio。安装完成后重新打开 PowerShell，再在 `lumina-server` 下运行：

```powershell
npm ci
node -e "const db = new (require('better-sqlite3'))(':memory:'); console.log(db.prepare('select 1 as ok').get()); db.close()"
npm run build
npm test -- --runInBand
```

`better-sqlite3@13.2.0` 包内含 Windows x64 预编译文件，但当前 lockfile 安装路径仍可能触发 npm 的隐式 `node-gyp rebuild`，并在使用预编译文件前检查编译工具；不能据此保证无需 Build Tools。`Python` 和 Node 头文件下载成功也不代表 C++ 编译工具已就绪。

如果同时有 `EPERM` 清理警告，先关闭后端、终端中的监视进程及可能占用 `node_modules` 的编辑器/杀毒扫描，再重试 `npm ci`。仍失败时确认当前目录是 `lumina-server`，只移除该目录下的 `node_modules` 后重试；**不要删除 `data` 或数据库文件**。必要时查看目录权限；不要为了绕过问题全局关闭安全软件。

为消除测试覆盖率链上的旧版 glob，`overrides` 只将 `test-exclude` 的 glob 强制替换为 13.x（跨主版本，超出 test-exclude 7 声明范围）；升级上游后应复核并移除 override。已运行 Jest 与覆盖率测试，但不能保证所有 glob 使用场景兼容。SQLite 驱动切换保持原先外键检查关闭的行为，部署前请备份数据库并针对自定义模块和数据做回归。


### 启动开发服务器

```bash
npm run start:dev
```

服务器将在 `http://localhost:3001` 启动

### 验证安装

```bash
# 获取所有模块列表
curl http://localhost:3001/api/modules

# 查询订单模块数据
curl http://localhost:3001/api/query/order

# 获取权限配置
curl http://localhost:3001/api/permissions/module/order
```

---

## 📚 API 文档

### 基础信息

- **Base URL**: `http://localhost:3001/api`
- **Content-Type**: `application/json`
- **CORS**: 已启用

### 模块管理 API

#### 1. 获取所有模块

```http
GET /api/modules
```

**响应示例**:
```json
[
  {
    "id": "order",
    "name": "订单模块",
    "desc": "包含订单主表、订单明细从表及标签多对多关联的演示模块",
    "entity": "orders",
    "count": 4,
    "active": true
  }
]
```

#### 2. 获取模块配置

```http
GET /api/modules/:id
```

**参数**:
- `id` - 模块 ID (例如: `order`)

**响应示例**:
```json
{
  "id": "order",
  "name": "订单模块",
  "description": "包含订单主表、订单明细从表及标签多对多关联的演示模块",
  "mainTable": { "tableName": "orders", "fields": ["..."] },
  "subTables": ["..."],
  "joinTables": ["..."],
  "relations": ["..."]
}
```

#### 3. 执行动态查询

```http
GET /api/query/:moduleId
```

**参数**:
- `moduleId` - 模块 ID

**响应示例**:
```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "order_no": "20240101001"
    }
  ],
  "count": 1
}
```

### 权限管理 API

#### 4. 设置权限配置

```http
POST /api/permissions/module/order
Content-Type: application/json

{
  "permissions": [
    "orders.order_no.READ",
    "orders.status.READ"
  ]
}
```

**响应示例**:
```json
{
  "success": true,
  "message": "成功设置 3 个权限节点",
  "permissionCount": 3
}
```

#### 5. 获取权限配置

```http
GET /api/permissions/module/order
```

**响应示例**:
```json
{
  "success": true,
  "moduleId": "order",
  "permissions": ["orders.order_no.READ"],
  "count": 1
}
```

#### 6. 检查单个权限

```http
GET /api/permissions/module/order/check?entity=orders&fieldName=order_no&operationType=READ
```

**响应示例**:
```json
{
  "success": true,
  "moduleId": "order",
  "permissionNode": "orders.order_no.READ",
  "hasPermission": true
}
```

#### 7. 清空权限配置

```http
POST /api/permissions/module/order/clear
```

**响应示例**:
```json
{
  "success": true,
  "message": "已清空权限配置，不允许任何字段"
}
```

---

## 🏗️ 架构设计

### 三层架构

```
┌─────────────────────────────────────────┐
│         REST API Layer                  │
│  (Controllers)                          │
│  - EngineController                     │
│  - PermissionsController                │
└──────────────┬──────────────────────────┘
               │
┌──────────────▼──────────────────────────┐
│      Business Logic Layer               │
│  (Services)                             │
│  - EngineService                        │
│  - ModulesService                       │
│  - PermissionsService                   │
└──────────────┬──────────────────────────┘
               │
┌──────────────▼──────────────────────────┐
│      Data Access Layer                  │
│  (DatabaseService, Knex.js)             │
│  - SQLite File Databases                │
│  - Query Building                       │
│  - Data Persistence                     │
└─────────────────────────────────────────┘
```

### 查询执行流程

```
用户请求
    ↓
GET /api/query/:moduleId
    ↓
[权限拦截] 检查全局权限配置
    ↓
权限集合为空? → YES → 拒绝查询
    ↓ NO
[字段过滤] 保留有权限的字段
    ↓
过滤后无字段? → YES → 拒绝查询
    ↓ NO
[查询构建] 生成 SQL 查询
    ↓
[Backend 转换] 执行 SQL 层转换
    ↓
[Frontend 转换] 执行 BFF 层转换
    ↓
返回结果
```

### 目录结构

```
lumina-server/
├── src/
│   ├── database/              # 数据库模块
│   │   ├── database.module.ts
│   │   └── database.service.ts
│   ├── engine/                # 查询引擎模块
│   │   ├── engine.controller.ts
│   │   ├── engine.module.ts
│   │   └── engine.service.ts
│   ├── modules/               # 业务模块配置
│   │   └── modules.service.ts
│   ├── permissions/           # 权限管理模块（位掩码列级权限）
│   │   ├── field-permissions.controller.ts
│   │   ├── permissions.module.ts
│   │   └── permissions.service.ts
│   ├── app.module.ts          # 应用主模块
│   └── main.ts                # 应用入口
├── doc/                       # 文档目录
├── test/                      # 测试文件
├── package.json
├── tsconfig.json
└── README.md
```

---

## 💾 数据库设计

### 核心表结构

#### 配置库表
- `module_meta`、`datasource_meta`、`table_meta`、`module_table_meta` - 模块、数据源和表配置
- `field_meta`、`relation`、`relation_field_meta` - 字段和关系配置
- `role`、`field_permission` - 角色与字段权限种子模型
- `sys_approval_chain_config`、`sys_approval_instance`、`sys_approval_task`、`sys_approval_log` - 审批流程

#### 业务演示表
- `orders` - 订单主表
- `order_items` - 订单明细
- `customer_profiles` - 客户档案
- `tags` - 标签
- `order_tags` - 订单与标签关联表

### 权限配置表

> 权限统一由 `field_permission` 表按 (field_meta_id, role_code) 记录位掩码：1=UPDATE、2=CREATE、4=READ；`admin` 默认全权限。旧 `sys_permission_config` 权限节点链路已移除（见 `doc/ORDER_MODULE_PLAN.md` §3.5）。

---

## 🔒 权限系统

### 设计原则

1. **默认拒绝 (Deny by Default)** - 未配置的字段默认不可访问
2. **显式授权 (Explicit Grant)** - 必须显式配置权限节点
3. **细粒度控制 (Fine-Grained)** - 字段级别的访问控制
4. **操作分离 (Operation Separation)** - SELECT/UPDATE/WRITE 独立控制

### 权限节点格式

```
{entity}.{fieldName}.{operationType}

示例:
- orders.order_no.READ                  # 订单号读取节点示例
- orders.amount.READ                    # 金额读取节点示例
- orders.remark.UPDATE                  # 备注更新节点示例
```

### 权限检查流程

```typescript
// 1. 加载权限配置 (应用启动时)
PermissionsService.loadPermissionsFromDatabase()

// 2. 查询时检查权限
if (permissions.size === 0) {
  return error("权限集合为空，无权访问任何字段");
}

// 3. 过滤字段
mappings = mappings.filter(mapping => {
  return mapping.physicalFields.every(field => {
    const node = `${field.entity}.${field.name}.SELECT`;
    return permissions.has(node);
  });
});

// 4. 验证结果
if (mappings.length === 0) {
  return error("无权访问该模块的任何字段");
}
```

### 使用示例

```bash
# 1. 为订单模块配置字段权限
curl -X POST http://localhost:3001/api/permissions/module/order \
  -H "Content-Type: application/json" \
  -d '{
    "permissions": [
      "orders.order_no.READ",
      "orders.status.READ"
    ]
  }'

# 2. 查询订单示例数据
curl http://localhost:3001/api/query/order

# 3. 清空权限 - 拒绝所有访问
curl -X POST http://localhost:3001/api/permissions/module/order/clear
```

---

## 👨‍💻 开发指南

### 本地开发

```bash
# 安装依赖
npm install

# 启动开发服务器 (热重载)
npm run start:dev

# 启动调试模式
npm run start:debug
```

### 代码规范

```bash
# 代码格式化
npm run format

# 代码检查
npm run lint

# 自动修复
npm run lint -- --fix
```

### 添加新模块

1. 在 `modules.service.ts` 中定义模块配置
2. 配置主表和关联表
3. 定义字段映射和转换函数
4. 在数据库中添加种子数据

```typescript
{
  id: 'custom',
  name: '自定义模块',
  desc: '模块描述',
  entity: 'custom_table',
  count: 0,
  active: true,
  primaryEntity: { name: 'custom_table', desc: '主表' },
  entities: [...],
  mappings: [...]
}
```

### 添加转换函数

在 `engine.service.ts` 中添加新的转换函数:

```typescript
private applyBffTransformers(data: any[], mappings: any[]): any[] {
  // 添加新的转换逻辑
  if (transformer === 'MY_CUSTOM_TRANSFORM') {
    // 实现转换逻辑
  }
}
```

---

## 🧪 测试

### 单元测试

```bash
# 运行所有测试
npm run test

# 监听模式
npm run test:watch

# 生成覆盖率报告
npm run test:cov
```

### 集成测试

```bash
# 运行 E2E 测试
npm run test:e2e
```

### 手动测试

```bash
# 测试模块列表
curl http://localhost:3001/api/modules

# 测试查询功能
curl http://localhost:3001/api/query/order

# 测试权限设置
curl -X POST http://localhost:3001/api/permissions/module/order \
  -H "Content-Type: application/json" \
  -d '{"permissions": ["orders.order_no.READ"]}'

# 测试权限过滤
curl http://localhost:3001/api/query/order
```

---

## 🚢 部署

### 构建生产版本

```bash
# 构建
npm run build

# 启动生产服务器
npm run start:prod
```

### 环境变量

服务端读取以下环境变量；SQLite 文件路径基于启动工作目录下的 `data/`，建库脚本从 `sql/` 加载：

```env
# 服务器配置
PORT=3001
HOST=0.0.0.0

# 启动时重建数据库文件（会删除 data/config.db 和 data/business.db）
DB_REBUILD_ON_START=false
```

### Docker 部署

```dockerfile
FROM node:18-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --only=production

COPY . .
RUN npm run build

EXPOSE 3001

CMD ["npm", "run", "start:prod"]
```

```bash
# 构建镜像
docker build -t lumina-backend .

# 运行容器
docker run -p 3001:3001 lumina-backend
```

---

## ❓ 常见问题

### Q: 数据库是否为内存数据库?

A: 当前服务使用 `data/config.db` 和 `data/business.db` 两个文件型 SQLite 数据库。`DB_REBUILD_ON_START=true` 会在启动时删除这两个文件并重新执行初始化脚本，请勿对需要保留的数据启用。

### Q: 如何添加用户认证?

A: 集成 Passport.js 和 JWT:

```bash
npm install @nestjs/passport @nestjs/jwt passport passport-jwt
```

### Q: 权限配置丢失怎么办?

A: 权限存储在配置库 `field_permission` 表（位掩码：1=UPDATE、2=CREATE、4=READ）。SQLite 数据库为文件存储，正常重启不会自动清空；误删后可删除 `data/` 目录重启以按 `sql/init_config.sql` 重新播种，或设置 `DB_REBUILD_ON_START=true`（会清空两份库文件，谨慎使用）。

### Q: 如何优化查询性能?

A: 
1. 添加数据库索引
2. 使用查询缓存
3. 限制返回字段数量
4. 使用分页查询

### Q: 如何调试 SQL 查询?

A: 启用 Knex 调试模式:

```typescript
KnexModule.forRoot({
  config: {
    debug: true, // 打印 SQL 语句
    // ...
  }
})
```

---

## 📖 相关文档

- [完整架构文档](../doc/lumina-server-guide.md)
- [权限系统详解](../PERMISSIONS_SYSTEM_FIXES.md)
- [API 快速参考](../PERMISSIONS_QUICK_REFERENCE.md)
- [NestJS 官方文档](https://docs.nestjs.com)
- [Knex.js 文档](https://knexjs.org)

---

## 📝 更新日志

### v1.1.0 (2026-04-26)
- ✅ 添加列级权限控制系统
- ✅ 修复异步初始化问题
- ✅ 添加数据库持久化支持
- ✅ 优化查询执行流程
- ✅ 完善 API 文档

### v1.0.0 (2026-04-25)
- ✅ 初始版本发布
- ✅ 动态查询引擎
- ✅ 订单示例业务数据与动态模块配置
- ✅ 5 个数据转换函数
- ✅ 双 SQLite 文件数据库（配置库与业务库）

---

## 🤝 贡献指南

欢迎提交 Issue 和 Pull Request！

1. Fork 本仓库
2. 创建特性分支 (`git checkout -b feature/AmazingFeature`)
3. 提交更改 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 开启 Pull Request

---

## 📄 许可证

本项目采用 MIT 许可证 - 详见 [LICENSE](LICENSE) 文件

---

## 👥 联系方式

- 项目主页: [GitHub Repository](#)
- 问题反馈: [Issues](#)
- 技术支持: [Discussions](#)

---

<div align="center">

**Built with ❤️ using NestJS**

⭐ 如果这个项目对你有帮助，请给一个 Star！

</div>

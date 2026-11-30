# Lumina 技术栈（当前仓库）

本文件记录 package manifests 中声明的当前依赖；版本范围取自 `package.json`，锁定安装版本以各应用的 `package-lock.json` 为准。未根据文档中的规划推断目标技术栈。

## 运行时与语言

| 应用 | 语言/运行时 | 版本约束/配置 |
|---|---|---|
| `lumina-server` | TypeScript / Node.js | README 声明 Node.js >=18、npm >=9；`tsconfig.json` target 为 ES2023，module/moduleResolution 为 NodeNext；package 未声明 `engines` |
| `lumina-vue` | JavaScript + TypeScript、Vue SFC | Vite 构建；package 未声明 Node.js `engines`；`type: module` |
| 数据存储 | SQLite | 两个本地 SQLite 文件，通过 Knex `sqlite3` client 连接 |

当前运行栈以两个应用的 package manifest、锁文件和源码配置为准。

## 服务端依赖（`lumina-server/package.json`）

**运行依赖**：`@nestjs/common ^11.0.1`、`@nestjs/core ^11.0.1`、`@nestjs/event-emitter ^3.1.0`、`@nestjs/platform-express ^11.0.1`、`knex ^3.2.9`、`nest-knexjs ^0.0.34`、`reflect-metadata ^0.2.2`、`rxjs ^7.8.1`、`sqlite3 ^6.0.1`。

**开发/测试依赖**：`@eslint/eslintrc ^3.2.0`、`@eslint/js ^9.18.0`、`@nestjs/cli ^11.0.0`、`@nestjs/schematics ^11.0.0`、`@nestjs/testing ^11.0.1`、`@types/express ^5.0.0`、`@types/jest ^30.0.0`、`@types/node ^24.0.0`、`@types/supertest ^7.0.0`、`eslint ^9.18.0`、`eslint-config-prettier ^10.0.1`、`eslint-plugin-prettier ^5.2.2`、`globals ^17.0.0`、`jest ^30.0.0`、`prettier ^3.4.2`、`source-map-support ^0.5.21`、`supertest ^7.0.0`、`ts-jest ^29.2.5`、`ts-loader ^9.5.2`、`ts-node ^10.9.2`、`tsconfig-paths ^4.2.0`、`typescript ^5.7.3`、`typescript-eslint ^8.20.0`。

## 前端依赖（`lumina-vue/package.json`）

**运行依赖**：`@dagrejs/dagre ^3.0.0`、`@element-plus/icons-vue ^2.3.2`、`@vue-flow/background ^1.3.2`、`@vue-flow/controls ^1.1.3`、`@vue-flow/core ^1.48.2`、`@vue-flow/minimap ^1.5.4`、`axios ^1.16.1`、`bpmn-js ^18.16.1`、`dagre ^0.8.5`、`element-plus ^2.14.2`、`html2canvas ^1.4.1`、`lucide-vue-next ^1.0.0`、`vue ^3.5.32`、`vue-router ^4.6.4`。

**开发依赖**：`@tailwindcss/container-queries ^0.1.1`、`@tailwindcss/forms ^0.5.11`、`@types/node ^26.1.1`、`@vitejs/plugin-vue ^6.0.6`、`autoprefixer ^10.5.0`、`postcss ^8.5.10`、`tailwindcss ^3.4.19`、`typescript ^6.0.3`、`vite ^8.0.10`、`vue-tsc ^3.3.7`。

## 框架配置与开发命令

- Nest CLI：`lumina-server/nest-cli.json`，sourceRoot=`src`，编译时清除 outDir。
- Nest TypeScript：`lumina-server/tsconfig.json`，装饰器元数据启用；`strictNullChecks: true`，`noImplicitAny: false`。
- 前端：`lumina-vue/vite.config.js` 仅注册 Vue 插件；Tailwind/PostCSS 分别由 `tailwind.config.js`、`postcss.config.js` 配置。
- 后端 scripts：`build`=`nest build`，`start:dev`=`nest start --watch`，`test`=`jest`，`test:e2e`=`jest --config ./test/jest-e2e.json`。
- 前端 scripts：`dev`=`vite`，`build`=`vite build`，`preview`=`vite preview`；manifest 未定义 test/lint script。

## 运行配置（源码证据）

- 服务端 `PORT` 默认 `3001`，`HOST` 默认 `0.0.0.0`。
- `DB_REBUILD_ON_START=true` 会删除 `lumina-server/data/business.db` 和 `config.db` 后重新初始化；此配置具有破坏性。
- DB 文件路径基于启动进程 `cwd` 的 `data/`，schema SQL 路径基于 `cwd/sql/`。
- 前端 Axios base URL 写死为 `http://localhost:3001/api`，timeout=`10000` ms。
- 后端 CORS 对任意 origin 反射允许并开放 credentials，来源于 `main.ts`。

## 代码中可观察到的技术约束

- 查询引擎使用 Knex 动态构造查询，并在服务代码中把部分 MySQL 表达式转换为 SQLite 表达式；行为跨数据库方言。
- `sqlite3` 是原生扩展依赖（package 依赖项）；Windows/Node 环境的预编译或构建兼容性会影响安装。
- `bpmn-js`、Vue Flow、Dagre 等流程/图相关依赖在 manifest 中声明；页面当前实际使用情况需按具体页面源码确认。
- 测试工具已声明，但本次源码枚举未发现 `*.spec.ts` 或 `lumina-server/test/`；前端没有测试脚本。
- 本清单不声称存在已弃用/EOL 依赖；仅凭当前静态 manifest 无法确认依赖支持周期状态。

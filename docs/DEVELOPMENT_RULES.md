# 团队统一开发规范（Engineering & Coding Standards）

> 本规范面向全体研发成员及参与协作的 AI 编程助手，用于统一代码风格、守住系统核心不变量、降低四人并行开发的集成摩擦，并确保代码库具备长期可维护性与清晰的版本可追溯性。

---

## 一、核心工程红线

任何提交或代码评审若触犯以下底线，必须直接退回修改：

### 1. 模块依赖方向单向封闭
```mermaid
flowchart LR
  MOBILE["apps/mobile (客户端)"] --> DOMAIN["packages/domain (纯TS领域内核)"]
  SERVER["apps/server (服务与编排)"] --> DOMAIN
```
- `packages/domain` 必须保持**零运行时框架依赖**（不引入 React、React Native、Expo、Fastify、SQLite 或网络库），保证所有业务算法可在 Node 端、移动端和单元测试中同构复用。
- 严禁 `apps/mobile` 直接引用 `apps/server` 的任何源码文件；前后端共享的一切类型、校验规则和纯计算逻辑必须下沉至 `packages/domain`。

### 2. 严禁运行期硬编码业务数据或虚构状态
- 运行期代码与默认数据库**不得预置任何写死的活动剧情、虚拟成员、测试账号或固定金额**；所有活动、群成员、消息、问答、投票、版本快照与待办均由真实用户操作产生。
- 自动化测试所需的样本构造统一放在各包的 `test/fixtures/` 目录，且仅运行在隔离的内存库或临时目录数据库上。

### 3. 数据来源透明与合规边界
- 任何由大模型推理、外部检索、气象接口或本地降级规则产生的结果，都必须附带结构化的 `DataProvenance` 元信息并在客户端诚实渲染来源标签。
- 严禁针对无公开 API 的第三方内容平台编写爬虫、绕过登录墙或伪造设备硬件回调；外部攻略仅允许通过合法搜索 API 或用户主动提交的公开链接解析。

### 4. 敏感操作必须显式确认且可撤回
- 涉及对外发出内容、写入设备系统日历、共享个人空闲日程、回滚团队方案版本、删除活动或清空个人数据的操作，必须先通过统一的确认交互组件（`ConfirmSheet`）由用户明确授权。
- 应用不代用户执行任何资金支付或第三方订票下单，仅在执行清单中跟踪提醒并引导用户本人完成。

### 5. 设计系统与业务代码物理隔离
- `apps/mobile/src/design-system/` 由负责 UI 系统的成员独占维护。
- 业务功能模块（`apps/mobile/src/features/*`）严禁出现裸写的十六进制色值、自定义阴影参数或随意覆盖基础控件样式；所有视觉属性必须消费 `theme.ts` 导出的语义 Token，样式拓展通过向 UI 负责人提需求统一迭代。

---

## 二、TypeScript 与代码组织标准

### 1. 严格类型约束
全仓继承根目录 `tsconfig.base.json`，统一开启：
- `strict: true`
- `noUncheckedIndexedAccess: true`
- `noImplicitReturns: true`
- `isolatedModules: true`

编写规范：
- **禁用 `any`**：网络入参、数据库 JSON 字段、大模型返回体、WebSocket 消息均先视为 `unknown`，经 Zod Schema 校验与解析后再进入类型安全域。
- **慎用类型断言**：禁止用 `as Foo` 掩盖结构不匹配；禁止使用 `@ts-ignore`，极特殊场景仅允许 `@ts-expect-error` 并附一行原因说明。
- **清晰导出边界**：领域内核的对外函数和接口必须声明显式返回类型与简短职责注释。

### 2. 命名规范

| 类别 | 约定风格 | 示例 |
| :--- | :--- | :--- |
| 目录名 | `kebab-case` | `version-control/`, `auth-friends/` |
| React 组件文件与符号 | `PascalCase` | `CommitGraphCard.tsx` / `CommitGraphCard` |
| React Hooks | `use` + `PascalCase` | `useRealtimeRoom.ts` / `useRealtimeRoom` |
| 普通 TS 模块与函数 | `camelCase` | `budgetCalculator.ts` / `deriveBudgetSummary` |
| 常量与业务错误码 | `UPPER_SNAKE_CASE` | `DEFAULT_LLM_TIMEOUT_MS`, `VOTE_OPTION_INVALID` |
| 数据库表与字段 | `snake_case`（表名用复数） | `plan_commits.short_hash` |
| REST / WS 载荷字段 | `camelCase` | `shortHash`, `perPersonTotal` |

### 3. 复杂度与可读性控制
- **单文件控制**：建议控制在 `300` 行以内；超过阈值时按「容器页面 / 纯展示子组件 / 状态与请求 Hook / 纯工具函数」拆分。
- **单函数控制**：单个函数体建议 `≤ 50` 行、分支嵌套 `≤ 3` 层，优先使用早返回（Guard Clauses）消除深层缩进。
- **格式统一**：2 空格缩进、单引号、保留分号、行宽 100 字符、尾随逗号、UTF-8 编码、LF 行尾。

---

## 三、系统核心业务不变量

下列五项不变量受自动化测试强保护，破坏任一项均视为阻塞性缺陷：

1. **预算单一派生原则（Single Source of Truth）**
   - 任何界面展示的人均花费、分项小计、剩余额度与超支状态，必须统一调用 `packages/domain` 的预算派生函数从**当前生效版本快照**实时计算。
   - 严禁在数据库另存冗余总价字段，也严禁在前端页面各自做二次加减，确保无论发生何种版本切换、回滚或分支变更，总价恒等于各明细之和，各页面数字绝对同步。
2. **版本快照不可变原则（Immutable History）**
   - `plan_commits` 一旦写入即为永久只读快照，严禁就地改写或物理删除历史提交。
   - 版本回滚仅调整活动的当前指针（`active_commit_id` 与 `active_branch`），同时保留主干最新指针（`latest_main_commit_id`），确保随时可以无损恢复。
   - 尚在协商中、未达确认条件的提案保存在独立的暂存表（`pending_proposals`），绝不污染正式版本链。
3. **投票互斥原子性原则（Atomic Exclusive Voting）**
   - 互斥选项组的投票、改选与撤回必须在单个数据库事务内串行执行，由数据库层的 `(vote_group_id, user_id)` 唯一约束兜底一人一票。
   - 客户端不得使用易漂移的本地自增/自减计数，应以服务端事务返回的新状态作为唯一权威源。
4. **全端状态一致性原则（Realtime Propagation）**
   - 凡影响群成员共享视图的写操作（群消息、成员加入、问答作答、投票、版本切换、待办变更），服务端在事务提交后必须立即通过 WebSocket 向房间广播事件，确保各在线端及本机跨页面红点/计数同步收敛。
5. **AI 编排容错与降级原则（Resilient Orchestration）**
   - 客户端严禁接触第三方大模型密钥或直连模型接口，一切推理请求必须经服务端编排层统一鉴权、限流、结构化校验与日志记录。
   - 外部模型超时（默认 `15s`）、返回非法 JSON、限流或未配置密钥时，编排器必须自动切入确定性规则引擎完成输出，并通过约束校验器把关，保证核心协同链路永不因外部依赖不可用而中断。

---

## 四、移动端跨端与交互健壮性要求

- **原生能力隔离**：通知调度、系统日历、剪贴板、安全密钥存储、外部地图跳转及厂商系统扩展桥接，全部收口于 `apps/mobile/src/system/`。业务层禁止直接 import 底层 Expo 原生包；所有封装方法必须自带 Web 环境降级分支与权限拒绝处理，确保 iOS、Android 与 Web 预览均零运行时崩溃。
- **防误触与安全区**：全部可交互热区不小于 `44×44pt`；涉及金额、距离、时间与哈希值的文本统一启用等宽数字（`tabular-nums`）；滚动页面底部必须留足悬浮底栏与设备安全区高度。
- **输入校验与状态完备**：所有提交动作均需前后端双端校验（空输入、非法格式给出明确中文引导）；任何异步数据块必须完整实现 Loading、Empty、Error（含重试）三种状态，禁止吞掉异常或直接向用户暴露底层英文栈信息。

---

## 五、Git 协作、提交与评审规范

### 1. 分支管理
- `main` 为受保护主干分支，始终保持可构建、可运行、测试全绿，禁止直接推送业务改动，必须通过 Pull Request 合并。
- 特性开发基于最新 `main` 拉出短生命周期分支：
  - `feat/<area>-<short-desc>`（新功能）
  - `fix/<area>-<short-desc>`（缺陷修复）
  - `refactor/<area>-<short-desc>`（重构）
  - `docs/<short-desc>`（文档更新）

### 2. 提交信息格式（Conventional Commits）
统一采用 `<type>(<scope>): <简洁动词短语>`：
- `type`：`feat` | `fix` | `refactor` | `style` | `test` | `docs` | `chore`
- `scope`：`domain` | `ui` | `ai` | `nexus` | `itinerary` | `versioning` | `collab` | `todo` | `auth` | `system` | `infra`
- 每次提交只包含一个逻辑内聚的改动单元，避免把格式调整、依赖升级与业务逻辑混在同一提交中。

### 3. PR 合入前必检清单
- [ ] 改动文件严格落在自身负责目录或已达成一致的共享契约范围内。
- [ ] 本地运行 `npm run typecheck` 与 `npm run test` 全部通过。
- [ ] 新增领域逻辑附带对应单元测试，新增或变更接口同步更新 `docs/API_SPEC.md`。
- [ ] 涉及 UI 改动的 PR 在手机视口检查过布局与安全区，无遮挡和告警。
- [ ] 确认未误提交 `.env`、数据库文件、临时日志或任何私钥/令牌。

---

## 六、配置安全与工程留痕

- 所有敏感配置通过环境变量注入，`.env*` 与本地 SQLite 数据文件永久列入 `.gitignore`；任何新增环境变量必须同步在 `.env.example` 中补充字段名、默认值及是否可选的说明。
- 依赖引入遵循最小化原则，新增第三方包需说明用途、包体影响与跨端（Android / iOS / Web）兼容性。
- 使用 AI 辅助编码生成核心模块或排查疑难问题时，开发者须逐行审阅理解生成逻辑并编写针对性验证用例，严禁未经验证直接合并；关键设计决策与排查结论按需记录在 PR 描述或工程变更日志中。

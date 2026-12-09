# 《合意成行 · AGREE · THEN GO》统一开发规则（v1.0）

> 本文档为四人团队（1 号 UI、2 号 AI/问答、3 号行程/版本、4 号协同/待办）及 AI 编程助手的**唯一权威开发契约**。所有代码合并至 `main` 前均须满足本规范，并直接对齐第二十届全国大学生软件创新大赛复赛「AI 辅助代码评测」对代码规范、模块划分与版本可追溯性的要求。

---

## 一、总则与五条不可违反的硬红线

1. **红线 1 · 五层单向依赖与标准传递物**
   - 系统按 **LifeOS（产品壳）× NEXUS（多智能体引擎）× DAYFLOW（个人日常）× MINDMAP（社交协同）× CITYPILOT（出行场景）** 分层，层与层之间**只允许**传递三类共享结构：`ConstraintSet`（约束集）、`PlanSnapshot / PlanCommit`（候选方案与版本快照）、`ChangeEvent`（变更事件）。
   - 依赖方向严格单向：`apps/mobile -> packages/domain`，`apps/server -> packages/domain`。
   - 严禁 `packages/domain` 反向依赖 React Native / Expo / Fastify / SQLite；严禁 `apps/mobile` 直接引用 `apps/server` 源码或私自重复编写预算、投票、Diff 计算逻辑。

2. **红线 2 · 数据诚实（严禁造假与爬虫）**
   - 任何 AI 生成方案、联网搜索攻略、实时天气、规则兜底结果，都**必须附带 `DataProvenance` 对象并在 UI 上通过 `ProvenanceBadge` 诚实标注来源**（如 `DeepSeek 实时` / `Open-Meteo 实时天气` / `规则引擎兜底`）。
   - 严禁伪造“已连接真实硬件/OPPO NFC 响应”、严禁写装饰性假满意度分数、严禁编写抖音/小红书爬虫代码（攻略仅走「搜索工具 API 或用户粘贴链接解析 + 大模型汇总」）。

3. **红线 3 · 严禁面向演示数据硬编码（100% 通用真实产品）**
   - 产品运行时代码与数据库**严禁内置写死的演示剧情、虚拟队友、模拟账号或硬编码金额**；所有活动、群成员、问答、差异识别、互斥投票、版本与待办均由真实注册用户动态创建与协作。
   - 测试用例所需的样本数据仅允许存在于 `test/fixtures/` 目录并运行于隔离测试库中，禁止混入生产/运行期代码。

4. **红线 4 · 用户可控与敏感操作确认门禁**
   - 支付、订票、订餐、对外发消息、写入手机系统日历、共享个人日程给群成员、版本回滚、删除活动记录等敏感或高影响操作，**一律必须先经 `ConfirmSheet` 由用户本人显式确认**，系统绝不代付、不代订、不静默生效。
   - 「我的 → 隐私与授权中心」必须保证通知、日程共享、偏好学习可随时一键关闭，且随时可导出 JSON 与彻底删除活动记录。

5. **红线 5 · UI 样式与业务逻辑物理隔离**
   - `apps/mobile/src/design-system/` 归 **1 号专职维护**。
   - **2 / 3 / 4 号严禁在各自页面硬编码色值（如 `#2563EB`）、自造圆角阴影或覆盖基础组件样式**，必须统一调用 `theme.ts` Token 与 1 号导出的组件；确需新增变体或改版式，先提给 1 号统一补充。

---

## 二、TypeScript 与代码质量规范

### 1. 编译器严格度与类型卫生
- 全仓统一 `tsconfig.base.json`：开启 `strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitReturns: true`、`forceConsistentCasingInFileNames: true`。
- **禁止使用 `any`**：外部输入（HTTP Body、LLM JSON、WS Payload）统一先标为 `unknown`，再经 **Zod Schema** 校验后进入业务逻辑。
- **禁止 `@ts-ignore`**：万不得已须用 `@ts-expect-error` 并紧跟原因注释。
- 导出接口与核心领域纯函数必须显式标注返回类型并附简洁 JSDoc。

### 2. 统一命名约定

| 对象类型 | 命名风格 | 正例 | 反例 |
| :--- | :--- | :--- | :--- |
| 目录名 | `kebab-case` | `ai-grill/`, `itinerary-git/` | `aiGrill/`, `Itinerary_Git/` |
| React 组件文件 & 组件名 | `PascalCase` | `BudgetBreakdownCard.tsx` | `budgetCard.tsx` |
| Hooks 文件 & 函数名 | `use` + `PascalCase` | `useActivitySync.ts` | `activityHook.ts` |
| 领域纯函数 / 工具模块 | `camelCase` | `gitEngine.ts` / `computeBudgetSummary` | `Git_Engine.ts` |
| 常量 / 错误码 | `UPPER_SNAKE_CASE` | `VOTE_CONFLICT`, `MAX_BUDGET_CAP` | `voteConflict` |
| SQLite 表名与列名 | `snake_case`（表名复数） | `plan_commits.short_hash` | `PlanCommit.shortHash` |
| API & TS 对象字段 | `camelCase` | `shortHash`, `perPersonTotal` | `short_hash` |

### 3. 复杂度与格式化底线
- 单文件建议 `≤ 300` 行，超过时拆分为「页面容器 + 展示卡片 + `useXxx` Hook」，禁止千行巨石文件。
- 单函数建议 `≤ 50` 行、条件嵌套 `≤ 3` 层，优先早返回（Early Return）。
- 统一格式化：2 空格缩进、单引号、分号结尾、尾随逗号、行宽 100、UTF-8 无 BOM、LF 换行。

---

## 三、五大核心业务不变量开发守则

1. **预算单一事实源（Budget SSOT）**
   - 首页预算卡、行程头标、预算明细进度条、版本历史对比，必须全部由 `computeBudgetSummary(activeCommit.snapshot)` 实时派生。
   - 严禁手算或硬编码展示金额；对任意活动、任意版本或分支切换与回滚，必须恒满足 `perPersonTotal === sum(budgetLines)`、`remaining === budgetCap - perPersonTotal`，且全站各入口数字严格一致。
2. **类 Git 版本不可变与非破坏回滚**
   - 已提交的 `plan_commits` 不可修改、不可删除；回滚仅移动 `active_commit_id` 与 `active_branch`，保留 `latest_main_commit_id`，保证「撤销回滚 / 恢复到最新版」随时可用。
   - 未获全员确认的折中提案只能存于 `pending_proposals`，不得提前混入正式版本链。
3. **二选一互斥投票原子一致性**
   - 选票增减必须在 SQLite 单个事务内原子完成，以 `UNIQUE(vote_group_id, user_id)` 强制一人一票。
   - 点击已选项 = 取消投票并减 1 票；改选同组另一项 = 原选项减 1 票、新选项加 1 票。
4. **全站状态即时同步**
   - 待办（增/删/改/完成/延后）、版本切换/回滚、群聊问答提交、互斥投票成功后，后端必须在同一次请求内经 WebSocket 广播，客户端统一刷新首页、子页与铃铛计数红点。
5. **AI 强校验与双模无感降级**
   - 移动端严禁直连大模型或内置任何第三方 API Key；全部走 `apps/server/src/nexus/`。
   - LLM 输出必须过 Zod + `ConflictValidator` 校验；超时（`15s`）、异常或未配 Key 时自动切确定性规则引擎并标注 `provenance.source = 'rule-engine'`。

---

## 四、移动端跨端兼容规范（React Native + Expo）

- 凡调用 `expo-notifications`、`expo-calendar`、`expo-secure-store`、`expo-clipboard`、外部地图拉起与 OPPO 桥接，**严禁在业务页面直接 import 原生包**，必须统一走 `apps/mobile/src/system/` 封装层，并内置 `Platform.OS === 'web'` 降级。
- 所有可点击热区 `≥ 44×44pt`；所有金额、版本号、短哈希必须开启等宽数字排版（`tabular-nums`）；可滚动页面底部必须预留悬浮胶囊导航栏与 SafeArea 留白（`paddingBottom ≥ 104`）。
- 所有输入表单必须有空值/非法格式中文拦截提示；所有异步区块须具备 Loading / Empty / Error + 重试三态。

---

## 五、Git 工作流、提交规范与 PR 准入

### 1. 分支规范
- `main`：稳定主干，**禁止直接 push**，一律走 Pull Request 合并。
- 四人特性分支：`feat/ui-<topic>`（1 号）、`feat/ai-<topic>`（2 号）、`feat/version-<topic>`（3 号）、`feat/collab-<topic>`（4 号）；缺陷修复 `fix/<scope>-<topic>`；文档 `docs/<topic>`。

### 2. Commit Message（Conventional Commits）
- 格式：`<type>(<scope>): <简洁变更说明>`
- `type`：`feat` | `fix` | `refactor` | `style` | `test` | `docs` | `chore`
- `scope`：`domain` | `ui` | `ai-grill` | `nexus` | `itinerary` | `git-engine` | `collab` | `todo` | `auth` | `system` | `infra`
- 示例：`feat(git-engine): 实现非破坏性版本回滚与撤销恢复`

### 3. PR 合并自检清单
- [ ] 未越界修改他人独占目录（尤其是 `design-system/`）。
- [ ] `npm run typecheck` 与 `npm run test` 全绿。
- [ ] 领域逻辑变更已补充单测，接口变更已同步更新 `docs/API_SPEC.md` 与共享类型。
- [ ] UI 变更已在 `430×900` 移动视口校验无遮挡、无红屏警告，并附截图。
- [ ] 未提交 `.env`、`*.db`、`*.sqlite*` 或任何真实 API Key。

---

## 六、密钥安全与 AI 辅助编程记录规范

- `.env`、`*.db*`、真实 Key 永久进入 `.gitignore`；新增环境变量须同步登记至 `.env.example` 并标注是否可选。
- 对齐大赛附件 7《AI 辅助编程交互记录文档模板》：鼓励全员用 AI 提效，但严禁盲贴未经审查与测试的代码；涉及架构设计、NEXUS 编排、类 Git 引擎、核心缺陷排查的关键 Prompt 与审查结论，按模块随手归档留痕。

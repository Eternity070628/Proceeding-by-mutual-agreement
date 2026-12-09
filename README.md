# 合意成行 · AGREE · THEN GO

> AI 帮一群人把各自的时间、预算和偏好，协商成一个大家都接受的方案——先合意，再成行。  
> 第二十届全国大学生软件创新大赛 · 赛题二「AI 融入日常」参赛作品

## 五层架构（分层合，非平铺合）

- **LifeOS（产品壳）**：`apps/mobile` — React Native + Expo Router 移动端 App（全新「清爽现代旅志风」UI，悬浮胶囊导航 + 渐变 AI 球 + 混合路线图 + 视觉 Git 轨道图）。
- **NEXUS（底层多智能体引擎）**：`apps/server/src/nexus` — 中央 Planner + 路线/预算/社交/天气 4 个并行 Agent + 冲突校验模块；支持 DeepSeek（OpenAI 兼容可替换）+ Tavily 搜索/链接解析 + Open-Meteo 实时天气 + 确定性规则引擎无感降级。
- **DAYFLOW（个人日常层）**：`packages/domain/src/dayflow` — 个人日程防撞、偏好沉淀、复盘更新与系统日历授权联动。
- **MINDMAP（社交协同层）**：`packages/domain/src/mindmap` — 单人 4 题 & 群聊 3 题 Grill Me 结构化追问、真/伪冲突差异识别、二选一原子互斥投票与暂存待确认区。
- **CITYPILOT（出行场景与类 Git 版本层）**：`packages/domain/src/citypilot` & `versioning` — 单源预算汇总器、双分支（`main` / `plan-b`）、短哈希、Diff 增删对比与非破坏性回滚/撤销回滚。

## 快速启动

```bash
# 1. 安装依赖
npm install

# 2. 复制环境变量（无需 Key 即可开箱运行，填入 DEEPSEEK_API_KEY 自动升级真实大模型）
cp .env.example apps/server/.env

# 3. 运行全量类型检查与自动化验收测试
npm run typecheck
npm run test

# 4. 启动后端服务（http://localhost:4000）
npm run dev:server

# 5. 新开终端启动移动端（手机 Expo Go 扫码或浏览器移动视图预览）
npm run dev:mobile
# 或直接打开 Web 移动预览：
npm run dev:web
```

## 项目工程文档索引

在编写任何业务代码前，团队全员（含 AI 助手）请先对齐以下 6 份核心文档：

| 文档 | 用途 | 主要读者 |
| :--- | :--- | :--- |
| [docs/DEVELOPMENT_RULES.md](./docs/DEVELOPMENT_RULES.md) | 统一开发规则、四条赛题硬红线、TS/命名规范、五大业务不变量与 Git/PR 准入 | **全员必读** |
| [docs/TEAM_DIVISION.md](./docs/TEAM_DIVISION.md) | 1–4 号职责清单、独占目录边界、模块交接契约与四阶段里程碑 | **全员必读** |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 五层系统架构、SQLite ER 图、NEXUS 多智能体双模降级、类 Git 引擎与 OPPO 桥接预留 | 2 / 3 / 4 号 & 技术报告 |
| [docs/API_SPEC.md](./docs/API_SPEC.md) | 全量 REST API、WebSocket 实时事件协议、错误码与共享 TypeScript 契约 | 2 / 3 / 4 号联调契约 |
| [docs/UI_DESIGN_SPEC.md](./docs/UI_DESIGN_SPEC.md) | 全新「清爽现代旅志风」色板 Token、12 页信息架构与组件 Props 契约 | **1 号主责** / 2、3、4 号消费 |
| [docs/TEST_ACCEPTANCE_PLAN.md](./docs/TEST_ACCEPTANCE_PLAN.md) | 计划书五大验收项、自动化测试矩阵、3 分钟答辩演示剧本与真实验证记录表 | **全员冻结验收** |


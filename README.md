# 合意成行 · AgreeThenGo

一款面向 3–8 人小群体活动（周末出游、聚餐、团建、短途行等）的移动端协同决策与行程执行应用。

群聊擅长闲聊，但不擅长收敛决策。**合意成行**将群体出行中最容易失控的环节——分散的偏好收集、隐蔽的利益分歧、反复推翻的行程修改、以及确认后无人跟进的琐事——重构为一套结构化、可追溯、可随时回滚的移动端协作流。

## 核心能力

- **结构化引导式需求采集**：通过渐进式多选与自由补充，把模糊的活动想法转化为带硬约束（时间窗、预算上限、忌口）和软偏好的标准约束集，并支持解析外部攻略链接。
- **多智能体协同规划与自校验**：服务端将规划任务拆分为路线、预算、群体偏好与实时气象四个并行子任务，汇合后经确定性约束校验器检查时间重叠、预算溢出与个人日程冲突，异常时自动局部修正；无外部模型 Key 或断网时无缝回退本地规则引擎，并向用户透明标注信息来源。
- **群内协同问答与冲突分级**：群成员围绕关键决策项各自作答，系统自动归并同维度答案，严格区分「必须表决的互斥冲突」与「可同时满足的表面差异」，配合数据库事务级互斥投票避免重复计票与拉扯。
- **不可变版本链与双分支应急管理**：每一次方案生成、协商转正或条件重排都会沉淀为带短哈希与字段级 Diff 的不可变快照；支持独立维护常规主分支（`main`）与应急备选分支（`plan-b`），支持非破坏性回滚与一键恢复，且全站预算金额始终由当前生效快照单一派生。
- **执行闭环与设备能力协同**：确认后的方案自动拆解为带负责人、截止节点与本地推送提醒的执行清单，支持授权读取/写入手机系统日历、外部地图一键导航以及完整的个人隐私控制与数据导出/删除。

## 工程结构

```text
Proceeding-by-mutual-agreement/
├── packages/domain/   # 纯 TypeScript 零框架依赖领域内核（约束、冲突、投票、预算、版本控制）
├── apps/server/       # Fastify + Node SQLite (WAL) + WebSocket 实时协同与多智能体服务
├── apps/mobile/       # React Native + Expo Router 原生移动端应用
└── docs/              # 完整工程设计、契约、视觉与质量保障文档
```

## 快速开始

```bash
# 安装工作区依赖
npm install

# 准备服务端配置（所有外部 API Key 均为可选，未配置时自动启用本地规则兜底）
# 首次初始化时生成独立的 JWT 签名密钥，已有配置时不会覆盖
node -e "const fs=require('node:fs');fs.writeFileSync('apps/server/.env',fs.readFileSync('.env.example','utf8').replace(/^JWT_SECRET=.*$/m,'JWT_SECRET='+require('node:crypto').randomBytes(32).toString('hex')),{flag:'wx'})"

# 已有 .env 若仍使用旧示例值或空值，请用密码管理器生成 32 字节随机密钥替换 JWT_SECRET
# 服务端拒绝缺失或旧示例密钥。更换密钥后，已有会话需要重新登录，请勿提交 .env

# 运行静态类型检查与全量自动化测试
npm run typecheck
npm run test

# 启动后端 API 与 WebSocket 服务
npm run dev:server

# 启动移动端（支持手机 Expo Go 真机调试或浏览器移动视口预览）
npm run dev:mobile
npm run dev:web
```

## 文档导航

| 文档 | 内容定位 |
| :--- | :--- |
| [docs/DEVELOPMENT_RULES.md](./docs/DEVELOPMENT_RULES.md) | 团队研发准则、架构红线、代码规范、核心业务不变量与 Git 协作流程 |
| [docs/TEAM_DIVISION.md](./docs/TEAM_DIVISION.md) | 四人研发泳道分工、目录所有权边界、跨模块契约与迭代交付定义 |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 系统分层架构、限界上下文、数据库 Schema、多智能体流水线与版本内核设计 |
| [docs/API_SPEC.md](./docs/API_SPEC.md) | REST 接口协议、WebSocket 实时同步事件、错误码与共享 TypeScript 契约 |
| [docs/UI_DESIGN_SPEC.md](./docs/UI_DESIGN_SPEC.md) | 「清爽现代旅志风」视觉设计系统、Token 规范、组件 Props 契约与全量页面交互 |
| [docs/TEST_ACCEPTANCE_PLAN.md](./docs/TEST_ACCEPTANCE_PLAN.md) | 分层测试策略、不变量校验矩阵、故障降级用例、性能基线与发布检查单 |

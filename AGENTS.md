# Repository Agent Instructions · 合意成行（AGREE · THEN GO）

Any AI coding agent or contributor working in this repository MUST read and follow the authoritative team docs before editing code:

1. **Engineering Standards & Non-Negotiable Redlines**: [docs/DEVELOPMENT_RULES.md](./docs/DEVELOPMENT_RULES.md)
   - Enforce unidirectional dependencies (`apps/mobile -> packages/domain`, `apps/server -> packages/domain`).
   - Never hardcode colors/shadows/styles outside `apps/mobile/src/design-system/` (owned exclusively by Member #1).
   - Never bypass `computeBudgetSummary()` (Budget SSOT), never mutate/delete historical `plan_commits`, never allow non-atomic exclusive voting.
   - Never hardcode demo scenarios, fake teammates, or fixed sample budgets into product runtime code; all runtime flows must work generically for real registered users and dynamically created activities.
   - Always attach honest `DataProvenance` metadata; never fabricate hardware/API responses or write scrapers for Douyin/Xiaohongshu.
   - Require explicit user confirmation (`ConfirmSheet`) before any external/destructive action.
2. **4-Member Directory Ownership**: [docs/TEAM_DIVISION.md](./docs/TEAM_DIVISION.md)
3. **Architecture & Data Model**: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
4. **REST API, WebSocket & Shared Types Contract**: [docs/API_SPEC.md](./docs/API_SPEC.md)
5. **UI Design System (Modern Travel Editorial)**: [docs/UI_DESIGN_SPEC.md](./docs/UI_DESIGN_SPEC.md)
   - Do NOT reuse visual styling from the legacy HTML prototype; follow the Modern Travel Editorial tokens and component Props contracts.
6. **Testing & Acceptance Criteria**: [docs/TEST_ACCEPTANCE_PLAN.md](./docs/TEST_ACCEPTANCE_PLAN.md)
   - Run `npm run typecheck` and `npm run test` before every commit/PR.

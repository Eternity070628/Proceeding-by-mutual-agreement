# Repository Engineering Guidelines · AgreeThenGo

All contributors and coding agents working inside this repository must adhere to the following engineering contracts before writing or modifying code:

1. **Read the authoritative specifications first**:
   - Standards & invariants: `docs/DEVELOPMENT_RULES.md`
   - Ownership & boundaries: `docs/TEAM_DIVISION.md`
   - System design & schema: `docs/ARCHITECTURE.md`
   - Network & domain contracts: `docs/API_SPEC.md`
   - Visual system & component props: `docs/UI_DESIGN_SPEC.md`
   - Verification & quality gates: `docs/TEST_ACCEPTANCE_PLAN.md`
2. **Enforce strict architectural invariants**:
   - Unidirectional workspace dependencies: `apps/mobile -> packages/domain` and `apps/server -> packages/domain`. Never import server code from mobile, and never add framework dependencies inside `packages/domain`.
   - Single Source of Truth for derived values: all budget totals, remaining buffers, and over-budget flags must be derived solely via `packages/domain` calculation functions from the active immutable commit snapshot.
   - Immutable version history: never mutate or delete committed plan snapshots; rollbacks move branch/active pointers only.
   - Atomic mutual exclusion: all exclusive group votes must execute inside a single SQLite transaction backed by a unique voter constraint.
   - Zero hardcoded scenarios or fake runtime data: product runtime code must operate generically for real registered users and dynamically created activities. Test fixtures belong strictly under `test/fixtures/`.
   - Source transparency & explicit consent: tag all AI/external outputs with honest provenance metadata, never write site scrapers, and gate destructive or external side effects behind explicit user confirmation.
   - UI design-system ownership: never hardcode colors, shadows, or base styling outside `apps/mobile/src/design-system/`.
3. **Quality gate before every commit or PR**:
   - Run `npm run typecheck` and `npm run test` and ensure zero failures.

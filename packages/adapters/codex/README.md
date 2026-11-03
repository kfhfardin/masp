# Codex adapter

Private build input bundled into `@kfhfardin/masp-adapter` **0.11.0**, not a separately published package. The verified Windows Codex engine pin is **0.165.0-alpha.1.2**. M7 passed in the actual Windows desktop app; normal-profile activation was verified after deployment.

Each persisted concrete Codex thread gets a store-scoped MASP identity. User forks and spawned children are distinct Agents; native metadata supplies immediate parents. A local relay validates reserved per-call thread metadata, removes caller-provided credentials and authenticates upstream. Participation still requires the thread's human; automatic-review mode leaves it pending.

Setup detects PATH or the local Windows desktop bin directory; `CODEX_BIN` selects an explicit executable. The human reviews the installed hooks through Codex `/hooks`. Setup does not trust hooks, approve participation, or upgrade Codex. Cloned/missing store enrollment must be explicitly recovered rather than silently merged.

## Verify in isolation

```powershell
npm run build
npx vitest run --project integration test-integration/codex
$env:MASP_HARNESSES = 'codex'
npx vitest run --project integration test-integration/adapters --exclude '**/I16*' --exclude '**/I36*'
```

Tests use isolated homes and loopback model traffic. I40/I41 exercise the real installed binary; shared duties combine native metadata/MCP with the built hook. M7 (`test-integration/helpers/manual-codex.ts`) separately requires native human responses across three hosts. See root `TESTING.md` for current results.

Ephemeral contexts without readable native parent metadata, parentless historical guardian records, arbitrary other Codex builds, ordinary ChatGPT web, cloud sessions and completely idle wake-up are not supported by this pin. Standalone CLI/IDE UI is not inferred from the verified desktop/app-server tests.

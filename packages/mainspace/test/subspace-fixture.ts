import { LOCAL_PRINCIPAL_ID } from "@masp/shared"
import { SqliteRepository } from "../src/db/sqlite.js"
import { RegistryService } from "../src/services/registry.js"
import { Ledger } from "../src/services/ledger.js"
import { DispatchService } from "../src/services/dispatch.js"
import { AesGcmSecretKey } from "../src/services/secret.js"
import { SubspaceService } from "../src/services/subspace.js"

export function fixture(limits: { members: number; message: number } = { members: 16, message: 16000 }) {
  let now = 1_800_000_000_000
  const repo = SqliteRepository.open(":memory:")
  repo.migrate()
  repo.ensurePrincipal(LOCAL_PRINCIPAL_ID, "owner", now)
  const ledger = new Ledger(repo)
  const registry = new RegistryService(repo, ledger, () => now)
  const dispatch = new DispatchService(repo, ledger, () => now)
  const key = AesGcmSecretKey.random()
  const rooms = new SubspaceService(repo, ledger, dispatch, key, () => now, 600_000, () => "owner", limits)
  const add = (name: string) => registry.register({
    platform: "opencode", host_session_id: name, handle: "@" + name,
    directory: "C:/project", host_version: "test", host_created_at: now, host_updated_at: now,
    origin: "live", idempotency_key: name,
  }).body.agent_id
  const a = add("owner-agent"), b = add("member-agent"), c = add("outside-agent")
  const open = () => rooms.open({ agent_id: a, purpose: "Review", members: [b] }).subspace.subspace_id
  return { repo, registry, dispatch, key, rooms, a, b, c, add, open,
    tick: (ms: number) => { now += ms },
    events: () => repo.listEvents({ since: 0, limit: 10_000 }),
  }
}

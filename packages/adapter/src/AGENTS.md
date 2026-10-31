# Universal adapter entry points

`cli.ts` dispatches install, upgrade, reconcile, watch, enable/disable and doctor. `catalog.ts` validates immutable package metadata. `relay.ts` is the standalone stdio entry and the default new-install Claude transport. No core functions here; unit targets belong to install/hosts/relay. Build/typecheck and I36/I38/I39/M6 passed in the documented scope. I37 is merged into I36.

Codex development: `relay.ts` loads the bundled `adapters/codex/binding.js` only when the durable launcher selects `codex-relay`; it never imports host-adapter source. Catalog entries pin supported Codex runtime evidence. I40/I41 and M7 are approved, with results separate from 0.9.0 acceptance.

`printInstall` is presentation-only: interactive terminals get a short all-host receipt and one app-first next step. Piped output and `--json` retain the machine-readable result. It does not restart a host, grant hook trust or imply native consent.

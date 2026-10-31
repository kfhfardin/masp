# Universal adapter entry points

`cli.ts` dispatches install, upgrade, reconcile, watch, enable/disable and doctor. `catalog.ts` validates immutable package metadata. `relay.ts` is the standalone stdio entry and the default new-install Claude transport. No core functions here; unit targets belong to install/hosts/relay. Build/typecheck and I36/I38/I39/M6 passed in the documented scope. I37 is merged into I36.

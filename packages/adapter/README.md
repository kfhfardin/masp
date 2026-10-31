# @kfhfardin/masp-adapter

The universal MASP installer: one distribution with OpenCode and Claude Code adapters.

**0.9.0 release for [LLD 08](../../docs/08-lld-unified-installation.md), published and locally deployed.** The migrated local suite passed 67 integration cases, including both hosts and the relay. M6 human acceptance passed; other native service-manager variants remain separately qualified. Detailed evidence is recorded in the repository's TESTING.md.

After a paired release is published and GitHub Packages credentials are configured:

```sh
npx --yes @kfhfardin/masp-adapter@<release> setup
```

Use `setup --plan` to inspect, `upgrade` for an explicit paired upgrade, `doctor --json` for diagnostics, and `enable`/`disable <platform>` for managed-host policy. The default installation stages durable runtimes and configures compatible detected hosts. `--no-watch` disables future-host reconciliation. `--no-service` attaches without starting a server. Host applications are never silently restarted.

New installations use the Claude recovery relay by default. `--claude-transport http` selects direct HTTP; existing managed installations retain their selected transport unless explicitly changed. Changing transport requires one reconnect in an existing Claude session. Once the relay is active, MainSpace outages reconnect automatically while that relay and the host remain alive.

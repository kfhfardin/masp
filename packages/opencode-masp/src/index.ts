import { Plugin } from "@opencode/plugin"
import { ActivityReporter } from "./activity.js"
import { Backfill, BackfillUnsupported } from "./backfill.js"
import { RegistrationBuilder } from "./builder.js"
import { MainSpaceClient } from "./client.js"
import { SessionFilter } from "./filter.js"
import { httpSessionLister, readServiceRegistration } from "./lister.js"
import { log } from "./log.js"
import { parseOptions } from "./options.js"
import { RegistrationQueue } from "./queue.js"
import { PluginStore } from "./store.js"
import type { PluginHost } from "./types.js"
import { SessionWatcher } from "./watcher.js"

export default Plugin.define({
  id: "masp",
  async setup(ctx) {
    // ctx is OpenCode's full Context; PluginHost is the slice this plugin uses (types.ts).
    const host = ctx as unknown as PluginHost
    const options = parseOptions(host.options, log.warn)
    const store = new PluginStore(host.storage)
    const client = new MainSpaceClient(options.server, options.requestTimeoutMs)
    const queue = new RegistrationQueue({ client, store, log })
    const builder = new RegistrationBuilder(host.app.version)
    const filter = new SessionFilter(host.location.directory)

    const considerLive = async (sessionID: string) => {
      if (await store.getAgent(sessionID)) return
      if (await store.getPending(sessionID)) return
      const session = await host.session.get({ sessionID })
      if (!filter.acceptsLive(session)) return
      await queue.enqueue(builder.build(session, "live"))
    }

    // 1. retry anything left over from a previous run
    const leftover = await queue.drain()
    if (leftover > 0) log.info(`retrying ${leftover} pending registration(s)`)

    // 2. backfill: every session OpenCode already has, all projects, subagents included (A9).
    //    Runtimes without ctx.session.list (< 2.2.0) are listed through the service's own HTTP API instead.
    try {
      const reg = typeof host.session.list === "function" ? undefined : readServiceRegistration()
      if (reg) log.info(`runtime has no session.list; backfilling through ${reg.url}/api/session`)
      const fallbackLister = reg ? httpSessionLister(reg) : undefined
      const count = await new Backfill({ host, store, builder, queue, log, fallbackLister }).run()
      if (count > 0) log.info(`backfill enqueued ${count} session(s)`)
    } catch (e) {
      if (e instanceof BackfillUnsupported) log.warn(`${e.message}; only sessions created from now on will be registered`)
      else log.warn("backfill incomplete; will retry on next start", e)
    }

    // 3. live: every new session from now on, subagents included (REG-7); plus activity so presence stays true
    const activity = new ActivityReporter({ client, store, log })
    const watcher = new SessionWatcher(host, log)
    watcher.start({
      onCreated: (data) => void considerLive(data.sessionID).catch((e) => log.warn(`could not consider ${data.sessionID}`, e)),
      onRenamed: (sessionID, title) => void activity.report(sessionID, title).catch((e) => log.debug(`title for ${sessionID} failed`, e)),
      onActivity: (sessionID) => void activity.report(sessionID).catch((e) => log.debug(`activity for ${sessionID} failed`, e)),
    })

    log.info(`ready; server=${options.server} location=${host.location.directory}`)
    return () => {
      watcher.stop()
      queue.stop()
    }
  },
})

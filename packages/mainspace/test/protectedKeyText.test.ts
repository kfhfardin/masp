import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { MOVED_STUB, protectedKeyText, systemVault, type KeyVault } from "../src/services/keystore.js"

const dir = () => mkdtempSync(join(tmpdir(), "masp-keystore-"))
function memoryVault(): KeyVault & { held: Map<string, string> } {
  const held = new Map<string, string>()
  return { kind: "dpapi", held, read: (n) => held.get(n), write: (n, t) => void held.set(n, t) }
}

describe("protectedKeyText", () => {
  it("creates a new key in the store and leaves no key file", () => {
    const d = dir(), vault = memoryVault()
    expect(protectedKeyText("secret.key", d, () => "k1\n", vault)).toBe("k1\n")
    expect(vault.held.get("secret.key")).toBe("k1\n")
    expect(readFileSync(join(d, "secret.key"), "utf8")).toBe(MOVED_STUB)
    expect(protectedKeyText("secret.key", d, () => "other\n", vault)).toBe("k1\n")
  })

  it("moves an existing key file into the store, proves it, and replaces the file with the marker", () => {
    const d = dir(), vault = memoryVault()
    writeFileSync(join(d, "connector.key"), "a\nb\n")
    expect(protectedKeyText("connector.key", d, () => "never\n", vault)).toBe("a\nb\n")
    expect(vault.held.get("connector.key")).toBe("a\nb\n")
    expect(readFileSync(join(d, "connector.key"), "utf8")).toBe(MOVED_STUB)
  })

  it("never makes a new key over one that exists", () => {
    const d = dir(), vault = memoryVault()
    vault.held.set("secret.key", "stored\n")
    writeFileSync(join(d, "secret.key"), "different\n")
    expect(() => protectedKeyText("secret.key", d, () => "x", vault)).toThrow(/differ/)
    writeFileSync(join(d, "secret.key"), MOVED_STUB)
    vault.held.clear()
    expect(() => protectedKeyText("secret.key", d, () => "x", vault)).toThrow(/no longer holds it/)
    expect(() => protectedKeyText("secret.key", d, () => "x", undefined)).toThrow(/system key store/)
    const failing: KeyVault = { kind: "keychain", read: () => { throw new Error("locked") }, write: () => {} }
    writeFileSync(join(d, "secret.key"), "kept\n")
    expect(() => protectedKeyText("secret.key", d, () => "x", failing)).toThrow(/locked/)
    expect(readFileSync(join(d, "secret.key"), "utf8")).toBe("kept\n")
  })

  it("leaves the key file in place when the store does not read it back", () => {
    const d = dir()
    const lossy: KeyVault = { kind: "libsecret", read: () => undefined, write: () => {} }
    writeFileSync(join(d, "secret.key"), "kept\n")
    expect(() => protectedKeyText("secret.key", d, () => "x", lossy)).toThrow(/read back/)
    expect(readFileSync(join(d, "secret.key"), "utf8")).toBe("kept\n")
  })

  it("with no store keeps the plain file, created once and private", () => {
    const d = dir()
    expect(protectedKeyText("secret.key", d, () => "k\n", undefined)).toBe("k\n")
    expect(protectedKeyText("secret.key", d, () => "other\n", undefined)).toBe("k\n")
    expect(existsSync(join(d, "secret.key"))).toBe(true)
  })

  it("picks the store by platform and MASP_KEY_STORE, and never puts a value on a command line", () => {
    const calls: { command: string; args: string[]; input: string }[] = []
    const exec = (command: string, args: string[], input: string) => { calls.push({ command, args, input }); return { status: 0, stdout: "", stderr: "" } }
    expect(systemVault("/d", { MASP_KEY_STORE: "file" }, "win32", exec)).toBeUndefined()
    expect(systemVault("/d", {}, "linux", exec)).toBeUndefined()
    expect(systemVault("/d", { MASP_KEY_STORE: "system" }, "linux", exec)?.kind).toBe("libsecret")
    expect(systemVault("/d", {}, "win32", exec)?.kind).toBe("dpapi")
    expect(() => systemVault("/d", { MASP_KEY_STORE: "keychain" }, "win32", exec)).toThrow(/auto, system or file/)
    systemVault("/d", { MASP_KEY_STORE: "system" }, "linux", exec)!.write("secret.key", "VALUE")
    systemVault("/d", { MASP_KEY_STORE: "system" }, "darwin", exec)!.write("secret.key", "VALUE")
    const b64 = Buffer.from("VALUE").toString("base64")
    for (const c of calls) expect(c.args.join(" ")).not.toContain(b64)
    expect(calls.map((c) => c.input).join("")).toContain(b64)
  })
})

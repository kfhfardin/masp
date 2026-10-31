// M7 Windows desktop activation. It isolates both native Codex state and the Chromium profile.
// Never copies account credentials, changes the ordinary app profile, or answers native prompts.
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const stateFile = process.argv[2]
if (!stateFile || process.platform !== "win32") throw new Error("Supply the M7 state file on Windows")
const state = JSON.parse(readFileSync(stateFile, "utf8")) as { home: string; server: string; codexThread?: string }
const pkg = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 InstallLocation,PackageFamilyName | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true })) as { InstallLocation: string; PackageFamilyName: string }
const executable = join(pkg.InstallLocation, "app/ChatGPT.exe")
const codexHome = join(state.home, ".codex"), userData = join(state.home, "codex-desktop-profile")
const wrapper = join(state.home, "open-m7-codex-desktop.cmd")
const launcher = join(state.home, "open-m7-codex-desktop.ps1")
for (const path of [executable, codexHome, userData, wrapper, state.home]) if (/["%&|<>^\r\n]/.test(path) || /[^\x20-\x7e]/.test(path)) throw new Error("M7 desktop wrapper needs an ASCII path without cmd metacharacters")
mkdirSync(userData, { recursive: true })
const threadLink = state.codexThread && /^[0-9a-f-]{36}$/.test(state.codexThread) ? ` "codex://threads/${state.codexThread}"` : ""
writeFileSync(wrapper, `@echo off\r\nset "CODEX_HOME=${codexHome}"\r\nset "CODEX_SQLITE_HOME=${codexHome}"\r\nset "CODEX_ELECTRON_USER_DATA_PATH=${userData}"\r\nset "MASP_DATA_DIR=${join(state.home, ".masp")}"\r\nset "MASP_SERVER=${state.server}"\r\nstart "" /b "${executable}" --user-data-dir="${userData}"${threadLink}\r\n`, { encoding: "ascii", mode: 0o600 })
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'"
writeFileSync(launcher, `Invoke-CommandInDesktopPackage -PackageFamilyName ${quote(pkg.PackageFamilyName)} -AppId 'App' -Command "$env:SystemRoot\\System32\\cmd.exe" -Args ${quote('/d /c "' + wrapper + '"')} -PreventBreakaway\n`, { mode: 0o600 })
execFileSync("powershell.exe", ["-NoProfile", "-File", launcher], { windowsHide: true, stdio: "inherit" })
console.log(JSON.stringify({ launcher, codexHome, userData, executable }))

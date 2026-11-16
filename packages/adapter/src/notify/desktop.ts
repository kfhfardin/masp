import { spawn } from "node:child_process"
// Any local notice: an invitation (LLD 10 §10) or a usage warning (LLD 11 §8). Only the title and body are shown.
type InviteNotice = { title: string; body: string }
import { windowsPowerShell } from "../install/process.js"

// Shows one notice with what the operating system already has: nothing leaves the machine and no service is involved
// (LLD 10 §10.2). Every system gets the same two things: a small window in front of other windows that the user closes
// with OK (system notification rules such as banners or Do Not Disturb cannot hide it), and an ordinary notification that
// stays in the notification list. Neither has an answer path. The worker does not wait for the window to be closed.
// Never throws; with no facility the notice is skipped. MASP_NOTIFY_COMMAND, a JSON argv array, replaces both (title and
// body are appended as arguments).

const WINDOWS_WINDOW = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object System.Windows.Forms.Form
$f.Text = $env:MASP_NOTICE_TITLE
$f.TopMost = $true
$f.ShowInTaskbar = $true
$f.FormBorderStyle = 'FixedDialog'
$f.MaximizeBox = $false
$f.MinimizeBox = $false
$f.ClientSize = New-Object System.Drawing.Size(420, 130)
$a = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$f.StartPosition = 'Manual'
$f.Location = New-Object System.Drawing.Point(($a.Right - 440), ($a.Bottom - 180))
$l = New-Object System.Windows.Forms.Label
$l.Text = $env:MASP_NOTICE_BODY
$l.UseMnemonic = $false
$l.SetBounds(16, 14, 388, 64)
$l.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$b = New-Object System.Windows.Forms.Button
$b.Text = 'OK'
$b.SetBounds(324, 88, 80, 28)
$b.DialogResult = 'OK'
$f.AcceptButton = $b
$f.Controls.AddRange(@($l, $b))
# Started hidden (no console window), Windows applies that hidden state to the first window shown: show it again explicitly.
Add-Type -Namespace MaspNotice -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);'
$f.Add_Shown({ [void][MaspNotice.Win]::ShowWindow($f.Handle, 5); $f.Activate() })
[void]$f.ShowDialog()`

const WINDOWS_TOAST = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$t = [Security.SecurityElement]::Escape($env:MASP_NOTICE_TITLE)
$b = [Security.SecurityElement]::Escape($env:MASP_NOTICE_BODY)
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual></toast>")
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))`

const MAC_SCRIPT = [
  "on run argv",
  "display notification (item 2 of argv) with title (item 1 of argv)",
  "display dialog (item 2 of argv) with title (item 1 of argv) buttons {\"OK\"} default button \"OK\" with icon note giving up after 3600",
  "end run",
].join("\n")

const markup = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64")

type Launch = [string, string[]]

function launches(notice: InviteNotice, env: NodeJS.ProcessEnv): Launch[][] {
  const custom = env.MASP_NOTIFY_COMMAND
  if (custom) {
    try {
      const argv = JSON.parse(custom) as unknown
      if (Array.isArray(argv) && argv.length > 0 && argv.every(a => typeof a === "string")) return [[[argv[0] as string, [...(argv.slice(1) as string[]), notice.title, notice.body]]]]
    } catch { /* an unusable override shows nothing rather than guessing */ }
    return []
  }
  // Title and body never enter a command line as code: Windows reads them from the environment, macOS and Linux as arguments.
  // Each inner list is tried in order until one starts; every outer entry is shown.
  if (process.platform === "win32") {
    // Only the system's own PowerShell, by absolute path; with none found the notice is skipped rather than resolved through PATH.
    const file = windowsPowerShell(env)
    if (!file) return []
    const ps = (script: string): Launch => [file, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded(script)]]
    return [[ps(WINDOWS_WINDOW)], [ps(WINDOWS_TOAST)]]
  }
  if (process.platform === "darwin") return [[["osascript", ["-e", MAC_SCRIPT, notice.title, notice.body]]]]
  // A critical notification stays on screen until closed on the common Linux desktops, so it still shows where no dialog tool exists.
  return [
    [["zenity", ["--info", "--no-markup", "--title", notice.title, "--text", notice.body]], ["kdialog", ["--title", notice.title, "--msgbox", notice.body]]],
    [["notify-send", ["--app-name=MASP", "--urgency=critical", notice.title, markup(notice.body)]]],
  ]
}

// Starts a program; true once it is running, false if it cannot start. Windows PowerShell exits at once when detached from
// a console, and Node ends a Windows child that is not detached when Node itself exits. So on Windows the window lives as
// long as the process that showed it: the long-running watcher does not wait, a one-shot command waits for the window.
function start([file, args]: Launch, env: NodeJS.ProcessEnv, wait: boolean, closed: Promise<unknown>[]): Promise<boolean> {
  return new Promise(resolve => {
    try {
      const child = spawn(file, args, { env, detached: process.platform !== "win32", stdio: "ignore", windowsHide: true })
      child.once("spawn", () => {
        if (wait) closed.push(new Promise(done => { if (child.exitCode !== null) done(undefined); else child.once("exit", done) }))
        else child.unref()
        resolve(true)
      })
      child.once("error", () => resolve(false))
    } catch { resolve(false) }
  })
}

export async function showNotice(notice: InviteNotice, env: NodeJS.ProcessEnv = process.env, opts: { wait?: boolean } = {}): Promise<boolean> {
  const shownEnv = { ...env, MASP_NOTICE_TITLE: notice.title, MASP_NOTICE_BODY: notice.body }
  const closed: Promise<unknown>[] = []
  let shown = false
  for (const choices of launches(notice, env)) {
    for (const launch of choices) if (await start(launch, shownEnv, opts.wait === true, closed)) { shown = true; break }
  }
  await Promise.all(closed)
  return shown
}

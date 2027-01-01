// Moves the real mouse of the computer, so it only runs when asked to (DOTORI_MOUSE): files are dragged out of an archive
// onto the desktop and into an Explorer window.
const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const { execFileSync, spawn } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { _electron } = require("playwright-core")
const engine = require("../electron/engine.cjs")

const skip = !process.env.DOTORI_MOUSE
const SHOTS = process.env.SHOTS
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "dotori-mouse-")))
const at = (...p) => path.join(root, ...p)
const powershell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8" })
const MOUSE = `Add-Type -Namespace W -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, System.IntPtr e); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][W.M]::SetProcessDPIAware()
function Move-To($x, $y, $n) { $p = [System.Windows.Forms.Cursor]::Position; for ($i = 1; $i -le $n; $i++) { [void][W.M]::SetCursorPos($p.X + ($x - $p.X) * $i / $n, $p.Y + ($y - $p.Y) * $i / $n); [W.M]::mouse_event(1, 0, 0, 0, 0); Start-Sleep -Milliseconds 15 } }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing`
const shot = (name) => {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $b = New-Object Drawing.Bitmap $s.Width, $s.Height; [Drawing.Graphics]::FromImage($b).CopyFromScreen(0, 0, 0, 0, $b.Size); $b.Save('${path.join(SHOTS, `${name}.png`)}')`)
}
// wait: how long the button is held before the mouse goes on, in milliseconds.
const drag = (from, to, wait) =>
  powershell(`${MOUSE}
[void][W.M]::SetCursorPos(${from.x}, ${from.y}); Start-Sleep -Milliseconds 200
[W.M]::mouse_event(2, 0, 0, 0, 0); Start-Sleep -Milliseconds 100
Move-To ${from.x + 30} ${from.y + 12} 10; Start-Sleep -Milliseconds ${wait}
Move-To ${to.x} ${to.y} 40; Start-Sleep -Milliseconds 400
[W.M]::mouse_event(4, 0, 0, 0, 0)`)
let app, page
const row = (name) => page.locator("tr[data-row]").filter({ hasText: name })
const onScreen = async (name) => {
  const box = await row(name).boundingBox()
  return app.evaluate(({ BrowserWindow, screen }, b) => {
    const c = BrowserWindow.getAllWindows()[0].getContentBounds()
    const p = screen.dipToScreenPoint({ x: Math.round(c.x + b.x + 120), y: Math.round(c.y + b.y + b.height / 2) })
    return { x: p.x, y: p.y }
  }, box)
}
const arrives = async (file, size) => {
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(file) && fs.statSync(file).size === size) return
    await new Promise((done) => setTimeout(done, 100))
  }
  assert.fail(`${file} did not arrive`)
}

before(async () => {
  if (skip) return
  fs.writeFileSync(at("도토리 시험 하나.txt"), "one")
  fs.writeFileSync(at("도토리 시험 둘.bin"), crypto.randomBytes(30e6))
  await engine.add({ archive: at("묶음.zip"), files: [at("도토리 시험 하나.txt"), at("도토리 시험 둘.bin")], format: "zip" })
  fs.mkdirSync(at("profile"))
  fs.writeFileSync(at("profile", "window.json"), JSON.stringify({ x: 0, y: 0, width: 720, height: 460, maximized: false }))
  powershell("(New-Object -ComObject Shell.Application).MinimizeAll()")
  app = await _electron.launch({ args: [path.join(__dirname, ".."), `--user-data-dir=${at("profile")}`, at("묶음.zip")] })
  page = await app.firstWindow()
  await row("도토리 시험 하나.txt").waitFor()
  await page.waitForTimeout(1000)
})
after(async () => {
  await app?.close()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test("dropped on the desktop", { skip }, async () => {
  const desktop = powershell("[Environment]::GetFolderPath('Desktop')").trim()
  const { width, height } = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().size)
  shot("1-before")
  for (const name of ["도토리 시험 하나.txt", "도토리 시험 둘.bin"]) {
    const file = path.join(desktop, name)
    assert.ok(!fs.existsSync(file))
    try {
      drag(await onScreen(name), { x: width - 120, y: height - 200 }, 1500)
      await arrives(file, fs.statSync(at(name)).size)
      assert.ok(fs.readFileSync(file).equals(fs.readFileSync(at(name))))
    } finally {
      shot(`2-${path.extname(name).slice(1)}`)
      fs.rmSync(file, { force: true })
    }
  }
})

test("dropped into an Explorer window", { skip }, async () => {
  fs.mkdirSync(at("받는 곳"))
  spawn("explorer.exe", [at("받는 곳")], { detached: true })
  await new Promise((done) => setTimeout(done, 4000))
  const place = powershell(`${MOUSE}
$w = @((New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.Document.Folder.Self.Path -eq '${at("받는 곳")}' })[0]
$w.Left = 740; $w.Top = 20; $w.Width = 284; $w.Height = 560; Start-Sleep -Milliseconds 500; "$($w.Left),$($w.Top),$($w.Width),$($w.Height)"`).trim().split(",").map(Number)
  try {
    drag(await onScreen("도토리 시험 하나.txt"), { x: place[0] + place[2] - 60, y: place[1] + place[3] - 120 }, 1500)
    await arrives(at("받는 곳", "도토리 시험 하나.txt"), 3)
  } finally {
    shot("3-explorer")
    powershell(`(New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.Document.Folder.Self.Path -eq '${at("받는 곳")}' } | ForEach-Object { $_.Quit() }`)
  }
})

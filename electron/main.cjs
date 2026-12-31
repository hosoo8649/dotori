const { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, shell } = require("electron")
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { pathToFileURL } = require("node:url")
const engine = require("./engine.cjs")

const PAGE = path.join(__dirname, "..", "dist", "index.html")
const TITLE_BAR = 44
// Mica needs Windows 11 22H2.
const MICA = process.platform === "win32" && Number(os.release().split(".")[2]) >= 22621
// Opening these straight from an archive would run them, so they have to be extracted first.
const RUNNABLE = /\.(exe|com|scr|pif|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|msix|appx|appinstaller|lnk|url|reg|cpl|dll|jar|chm|iso|img|vhd|vhdx)$/i
const ARCHIVE = /\.(zip|zipx|7z|rar|tar|gz|tgz|bz2|tbz2?|xz|txz|zst|tzst|br|lz4|lz5|liz|lz|cab|wim|esd|arj|lzh|lha|z|cpio|rpm|deb|001)$/i

// A plain folder name for settings, whatever the display name is.
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(app.getPath("appData"), "Dotori"))
app.setAppUserModelId("Dotori")

let win
let tempRoot
const jobs = new Map()

const pathFromArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith("-") && path.isAbsolute(a) && fs.existsSync(a)) ?? null

function overlay() {
  return { color: "#00000000", symbolColor: nativeTheme.shouldUseDarkColors ? "#fafafa" : "#18181b", height: TITLE_BAR }
}

const boundsFile = () => path.join(app.getPath("userData"), "window.json")
// The size and place from last time, unless that screen is gone.
function savedBounds() {
  try {
    const { x, y, width, height, maximized } = JSON.parse(fs.readFileSync(boundsFile(), "utf8"))
    if (![x, y, width, height].every(Number.isInteger)) return {}
    const area = screen.getDisplayMatching({ x, y, width, height }).workArea
    const visible = x < area.x + area.width - 80 && x + width > area.x + 80 && y >= area.y - 10 && y < area.y + area.height - 80
    return visible ? { x, y, width, height, maximized } : { maximized }
  } catch {
    return {}
  }
}

function createWindow() {
  const { maximized, ...bounds } = savedBounds()
  win = new BrowserWindow({
    width: 1080,
    height: 700,
    ...bounds,
    minWidth: 720,
    minHeight: 460,
    show: false,
    title: "도토리",
    icon: path.join(__dirname, "..", "public", "app.ico"),
    titleBarStyle: "hidden",
    titleBarOverlay: overlay(),
    backgroundColor: MICA ? "#00000000" : nativeTheme.shouldUseDarkColors ? "#0a0a0a" : "#ffffff",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  win.webContents.on("will-navigate", (e) => e.preventDefault())
  win.once("ready-to-show", () => (maximized ? win.maximize() : win.show()))
  win.on("close", () => {
    try {
      fs.writeFileSync(boundsFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }))
    } catch {
      // Losing the window position is not worth stopping for.
    }
  })
  win.on("focus", () => win.flashFrame(false))
  win.loadFile(PAGE)
}

async function openItem({ archive, item, password }, ctx) {
  const nested = ARCHIVE.test(item)
  if (!nested && RUNNABLE.test(item)) throw new engine.EngineError("BLOCKED", "실행 파일은 바로 열 수 없습니다. 먼저 압축을 풀어 주세요.")
  tempRoot ??= await fsp.mkdtemp(path.join(app.getPath("temp"), "dotori-open-"))
  const dest = await fsp.mkdtemp(path.join(tempRoot, "item-"))
  const parent = path.win32.dirname(item)
  await engine.extract({ archive, items: [item], base: parent === "." ? "" : parent, dest, password }, ctx)
  const file = path.join(dest, path.win32.basename(item))
  if (nested) return { archive: file }
  const failure = await shell.openPath(file)
  if (failure) throw new engine.EngineError("FAILED", "이 파일을 열 프로그램을 찾지 못했습니다.")
  return {}
}

async function transfer({ archive, items, base, files, dest, overwrite, move, keepOrigin, password }, ctx) {
  if (!archive) return engine.transferFiles({ files, dest, overwrite, move }, ctx)
  // A skipped file was not copied, so deleting it from the archive afterwards would lose it.
  if (move && overwrite === "skip") throw new engine.EngineError("BAD_REQUEST", "이동할 때는 건너뛰기를 쓸 수 없습니다.")
  await engine.extract({ archive, items, base, dest, overwrite, keepOrigin, password }, ctx)
  if (move) await engine.remove({ archive, items, password }, ctx)
}

const isTemp = (file) => Boolean(tempRoot && engine.isInside(tempRoot, file))

const handlers = {
  initial: async () => ({
    path: pathFromArgs(process.argv),
    home: app.getPath("desktop"),
    engine: await engine.engineInfo().catch(() => null),
    mica: MICA,
  }),
  listDir: ({ dir }) => engine.listDir(dir),
  resolve: async ({ target }) => {
    const stat = await fsp.stat(target).catch(() => null)
    return stat ? (stat.isDirectory() ? "folder" : "file") : null
  },
  openArchive: async ({ file, password }) => {
    const info = await engine.openArchive(file, password)
    return isTemp(file) ? { ...info, writable: false } : info
  },
  openFile: async ({ file }) => {
    if (await shell.openPath(file)) throw new engine.EngineError("FAILED", "이 파일을 열 프로그램을 찾지 못했습니다.")
  },
  showFolder: async ({ dir }) => void (await shell.openPath(dir)),
  reveal: ({ file }) => shell.showItemInFolder(file),
  pickFolder: async ({ dir }) => (await dialog.showOpenDialog(win, { defaultPath: dir, properties: ["openDirectory", "createDirectory"] })).filePaths[0] ?? null,
  pickFiles: async ({ folders }) => (await dialog.showOpenDialog(win, { properties: [folders ? "openDirectory" : "openFile", "multiSelections"] })).filePaths,
  trash: async ({ files }) => {
    for (const file of files) await shell.trashItem(file)
  },
  rename: (p) => engine.rename(p),
  makeFolder: (p) => engine.makeFolder(p),
  setTheme: ({ theme }) => {
    nativeTheme.themeSource = theme
    win.setTitleBarOverlay(overlay())
  },
  setMica: ({ on }) => MICA && win.setBackgroundMaterial(on ? "mica" : "none"),
  extract: (p, ctx) => engine.extract(p, ctx),
  add: (p, ctx) => engine.add(p, ctx),
  remove: (p, ctx) => engine.remove(p, ctx),
  test: (p, ctx) => engine.test(p, ctx),
  hash: (p, ctx) => engine.hash(p, ctx),
  transfer,
  openItem,
}

ipcMain.handle("call", async (event, name, payload = {}, jobId) => {
  if (event.senderFrame?.url.split(/[?#]/)[0].toLowerCase() !== pathToFileURL(PAGE).href.toLowerCase()) throw new Error("Unexpected sender")
  if (!Object.hasOwn(handlers, name)) throw new Error(`Unknown call: ${name}`)
  const controller = new AbortController()
  const started = Date.now()
  if (jobId) jobs.set(jobId, controller)
  try {
    const onProgress = (percent) => {
      if (event.sender.isDestroyed()) return
      event.sender.send("progress", { id: jobId, percent })
      win.setProgressBar(percent / 100)
    }
    const data = await handlers[name](payload, { signal: controller.signal, onProgress })
    // As text, because handing over a large object is copied field by field and takes several times longer.
    return { ok: true, json: JSON.stringify(data) }
  } catch (e) {
    if (!(e instanceof engine.EngineError)) console.error(name, e)
    const denied = e.code === "EPERM" || e.code === "EACCES"
    const message = e instanceof engine.EngineError ? e.message : denied ? "이 위치에 접근할 권한이 없습니다." : "작업을 끝내지 못했습니다."
    return { ok: false, code: e.code ?? "FAILED", message }
  } finally {
    if (jobId) {
      jobs.delete(jobId)
      if (!win.isDestroyed()) {
        win.setProgressBar(-1)
        if (!win.isFocused() && Date.now() - started > 3000) win.flashFrame(true)
      }
    }
  }
})
ipcMain.on("cancel", (_e, jobId) => jobs.get(jobId)?.abort())
nativeTheme.on("updated", () => win && !win.isDestroyed() && win.setTitleBarOverlay(overlay()))

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on("second-instance", (_e, argv) => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
    const target = argv.slice(1).find((a) => !a.startsWith("-") && path.isAbsolute(a) && fs.existsSync(a) && fs.statSync(a).isFile() && !/electron\.exe$/i.test(a))
    if (target) win.webContents.send("open-path", target)
  })
  // Reading the archive starts right away, so the list is ready by the time the window can show it.
  engine.engineInfo().catch(() => {})
  const first = pathFromArgs(process.argv)
  if (first && fs.statSync(first).isFile()) engine.openArchive(first).catch(() => {})
  app.whenReady().then(createWindow)
  app.on("window-all-closed", () => app.quit())
  app.on("quit", () => tempRoot && fs.rmSync(tempRoot, { recursive: true, force: true }))
}

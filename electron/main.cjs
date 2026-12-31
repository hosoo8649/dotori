const { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, screen, shell } = require("electron")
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

const IMAGES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml", ico: "image/x-icon", avif: "image/avif" }
// Commands of the Explorer menu.
const MENU = { "--extract-here": "here", "--extract-folder": "folder", "--pack": "pack" }

// A plain folder name for settings, whatever the display name is.
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(app.getPath("appData"), "Dotori"))
app.setAppUserModelId("Dotori")

let win
let tempRoot
const jobs = new Map()

// Files the user opened from the archive, with what they looked like then.
const opened = new Map()
let closing = false

function readArgs(argv) {
  const own = [process.execPath, app.getAppPath()].map((p) => path.resolve(p).toLowerCase())
  const files = argv.filter((a) => !a.startsWith("-") && path.isAbsolute(a) && !own.includes(path.resolve(a).toLowerCase()) && fs.existsSync(a))
  return { action: MENU[argv.find((a) => Object.hasOwn(MENU, a))], files }
}
const first = readArgs(process.argv)
// Extracting from the menu needs no window unless it takes a while, so the app comes and goes on its own.
let quiet = first.action === "here" || first.action === "folder"

// Explorer starts the app once per selected file. Those starts are gathered into one task.
const tasks = []
let pageReady = false
let taskTimer
function collect(action, files) {
  if (!files.length) return
  if (tasks.at(-1)?.action === action) tasks.at(-1).files.push(...files)
  else tasks.push({ action, files })
  deliverSoon()
}
function deliverSoon() {
  clearTimeout(taskTimer)
  if (pageReady && tasks.length) taskTimer = setTimeout(() => tasks.splice(0).forEach((t) => win.webContents.send("shell-action", t)), 400)
}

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

let showTimer
let startMaximized = false
function showWindow() {
  clearTimeout(showTimer)
  if (win.isVisible()) return
  // For the tests, so that their windows do not catch what the user is typing.
  if (app.commandLine.hasSwitch("inactive")) win.showInactive()
  else if (startMaximized) win.maximize()
  else win.show()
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
  startMaximized = Boolean(maximized)
  win.once("ready-to-show", () => {
    if (quiet) showTimer = setTimeout(showWindow, 1500)
    else showWindow()
  })
  win.on("close", (e) => {
    // The opened copies are deleted with the app, so changes in them are asked about first.
    if ([...opened.values()].some(isChanged)) {
      e.preventDefault()
      closing = true
      askAboutChanges()
      return
    }
    try {
      fs.writeFileSync(boundsFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }))
    } catch {
      // Losing the window position is not worth stopping for.
    }
  })
  win.on("focus", () => {
    win.flashFrame(false)
    askAboutChanges()
  })
  win.loadFile(PAGE)
}

const lookOf = (file) => {
  const s = fs.statSync(file, { throwIfNoEntry: false })
  return s ? `${s.mtimeMs}|${s.size}` : null
}
function isChanged(o) {
  const now = lookOf(o.file)
  return now !== null && now !== o.look
}
function askAboutChanges() {
  const news = [...opened].filter(([, o]) => !o.asking && isChanged(o))
  for (const [, o] of news) o.asking = true
  if (news.length) {
    showWindow()
    win.webContents.send("edited", news.map(([id, o]) => ({ id, name: path.basename(o.file), archive: o.archive })))
  }
}
async function answerChange({ id, save }, ctx) {
  const o = opened.get(id)
  if (!o) return
  const look = lookOf(o.file)
  try {
    if (save) await engine.replaceItem(o, ctx)
    o.look = look
  } catch (e) {
    closing = false
    throw e
  } finally {
    o.asking = false
  }
  if (closing && ![...opened.values()].some(isChanged)) setImmediate(() => win.close())
}

async function tempFolder(name) {
  tempRoot ??= await fsp.mkdtemp(path.join(app.getPath("temp"), "dotori-open-"))
  return fsp.mkdtemp(path.join(tempRoot, `${name}-`))
}

async function openItem({ archive, item, password }, ctx) {
  const nested = ARCHIVE.test(item)
  if (!nested && RUNNABLE.test(item)) throw new engine.EngineError("BLOCKED", "실행 파일은 바로 열 수 없습니다. 먼저 압축을 풀어 주세요.")
  const dest = await tempFolder("item")
  const parent = path.win32.dirname(item)
  await engine.extract({ archive, items: [item], base: parent === "." ? "" : parent, dest, password }, ctx)
  const file = path.join(dest, engine.joined(path.win32.basename(item)))
  if (nested) return { archive: file }
  const info = await engine.openArchive(archive, password)
  // A joined name would be added next to the old one instead of replacing it.
  if (info.writable && !isTemp(archive) && item === engine.joined(item))
    opened.set(path.basename(dest), { archive, item, file, format: info.type, password: info.encrypted ? password : undefined, look: lookOf(file), asking: false })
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

// Files being dragged out have to exist first, so they are extracted to a temporary folder.
let ready = { key: "", files: [] }
async function dragPrepare({ archive, items, base, keepOrigin, password }, ctx) {
  const stat = await fsp.stat(archive)
  const key = JSON.stringify([archive, stat.mtimeMs, stat.size, items, (await engine.openArchive(archive, password)).codepage])
  if (ready.key === key && ready.files.every((f) => fs.existsSync(f))) return ready.files
  const dest = await tempFolder("drag")
  await engine.extract({ archive, items, base, dest, keepOrigin, password }, ctx)
  const files = items.map((i) => path.join(dest, engine.joined(base ? i.slice(base.length + 1) : i))).filter((f) => fs.existsSync(f))
  if (!files.length) throw new engine.EngineError("FAILED", "파일을 꺼내지 못했습니다. ‘압축 풀기’를 써 주세요.")
  ready = { key, files }
  return files
}
function startDrag({ files }) {
  const icon = nativeImage.createFromPath(path.join(__dirname, "..", "public", "app.ico")).resize({ width: 32, height: 32 })
  win.webContents.startDrag({ file: files[0], files, icon })
}

function decodeText(data) {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data)
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data)
  } catch {
    // Older Korean text files.
    return new TextDecoder("euc-kr").decode(data)
  }
}
async function preview({ archive, item, password }, ctx) {
  const type = IMAGES[path.extname(item).slice(1).toLowerCase()]
  const limit = (type ? 40 : 2) * 1024 * 1024
  if (!archive && (await fsp.stat(item)).size > limit) throw new engine.EngineError("TOO_BIG", "미리 보기에는 너무 큰 파일입니다.")
  const data = archive ? await engine.readItem({ archive, item, password, limit }, ctx) : await fsp.readFile(item)
  return type ? { kind: "image", url: `data:${type};base64,${data.toString("base64")}` } : { kind: "text", text: decodeText(data) }
}

const isTemp = (file) => Boolean(tempRoot && engine.isInside(tempRoot, file))

const handlers = {
  initial: async () => {
    const info = await engine.engineInfo().catch(() => null)
    pageReady = true
    deliverSoon()
    return {
      path: first.action ? null : (first.files[0] ?? null),
      home: app.getPath("desktop"),
      folder: first.action && first.files.length ? path.dirname(first.files[0]) : null,
      engine: info,
      mica: MICA,
    }
  },
  getEngine: () => shell.openExternal("https://www.7-zip.org/"),
  showWindow,
  // Closes the app again if it was only started to extract from the menu.
  menuDone: () => {
    if (quiet && !tasks.length) setImmediate(() => win.close())
  },
  listDir: ({ dir }) => engine.listDir(dir),
  resolve: async ({ target }) => {
    const stat = await fsp.stat(target).catch(() => null)
    return stat ? (stat.isDirectory() ? "folder" : "file") : null
  },
  openArchive: async ({ file, password }) => {
    const info = await engine.openArchive(file, password)
    return isTemp(file) ? { ...info, writable: false } : info
  },
  setCodepage: (p) => engine.setCodepage(p),
  preview,
  dragPrepare,
  startDrag,
  answerChange,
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
  if (first.action) collect(first.action, first.files)
  app.on("second-instance", (_e, argv) => {
    const { action, files } = readArgs(argv)
    if (action) collect(action, files)
    if (!win || win.isDestroyed()) return
    if (!action) {
      quiet = false
      showWindow()
    }
    if (win.isMinimized()) win.restore()
    if (win.isVisible() && !app.commandLine.hasSwitch("inactive")) win.focus()
    if (!action && files.length) win.webContents.send("open-path", files[0])
  })
  // Reading the archive starts right away, so the list is ready by the time the window can show it.
  engine.engineInfo().catch(() => {})
  if (first.files.length && first.action !== "pack" && fs.statSync(first.files[0]).isFile()) engine.openArchive(first.files[0]).catch(() => {})
  app.whenReady().then(createWindow)
  app.on("window-all-closed", () => app.quit())
  app.on("quit", () => {
    try {
      if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // Another program still has one of the files open. Windows clears the temporary folder later.
    }
  })
}

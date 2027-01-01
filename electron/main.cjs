const { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, safeStorage, screen, shell } = require("electron")
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { pathToFileURL } = require("node:url")
const engine = require("./engine.cjs")
const passwordStore = require("./passwords.cjs")

const PAGE = path.join(__dirname, "..", "dist", "index.html")
const TITLE_BAR = 44
// Mica needs Windows 11 22H2.
const MICA = process.platform === "win32" && Number(os.release().split(".")[2]) >= 22621
// Opening these straight from an archive would run them, so they have to be extracted first.
const RUNNABLE = /\.(exe|com|scr|pif|bat|cmd|ps1|psm1|ps1xml|vb|vbs|vbe|js|jse|ws|wsf|wsc|wsh|sct|hta|msc|msi|msp|mst|msu|msix|msixbundle|appx|appxbundle|appinstaller|application|appref-ms|gadget|lnk|url|website|library-ms|search-ms|searchconnector-ms|settingcontent-ms|diagcab|diagpkg|theme|themepack|deskthemepack|rdp|reg|inf|cpl|dll|xll|jar|jnlp|py|pyw|pyz|chm|hlp|iso|img|vhd|vhdx)$/i
const ARCHIVE = /\.(zip|zipx|7z|rar|tar|gz|tgz|bz2|tbz2?|xz|txz|zst|tzst|br|lz4|lz5|liz|lz|cab|wim|esd|arj|lzh|lha|z|cpio|rpm|deb|alz|egg|001)$/i

const IMAGES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml", ico: "image/x-icon", avif: "image/avif" }
// Commands of the Explorer menu.
const MENU = { "--extract-here": "here", "--extract-folder": "folder", "--pack": "pack" }

// A plain folder name for settings, whatever the display name is.
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(app.getPath("appData"), "Dotori"))
app.setAppUserModelId("Dotori")

const boundsFile = () => path.join(app.getPath("userData"), "window.json")
function lastWindow() {
  try {
    return JSON.parse(fs.readFileSync(boundsFile(), "utf8"))
  } catch {
    return {}
  }
}
// The screen is a plain list. Without the graphics card and a separate network process it opens sooner and
// needs less memory. It scrolls just as smoothly up to about this many pixels, so only larger windows use the card.
if (!(lastWindow().pixels > 3e6)) app.disableHardwareAcceleration()
app.commandLine.appendSwitch("enable-features", "NetworkServiceInProcess2")

const passwords = passwordStore(path.join(app.getPath("userData"), "passwords.dat"), { lock: (text) => safeStorage.encryptString(text), unlock: (data) => safeStorage.decryptString(data) })

let win
let tempRoot
const jobs = new Map()
// Jobs that write something, so closing the window in the middle of one is asked about first.
const WRITING = new Set(["extract", "add", "remove", "rename", "repair", "transfer", "answerChange"])
const isBusy = () => [...jobs.values()].some((j) => WRITING.has(j.name))
let leaving = false

// Files the user opened from the archive, with what they looked like then.
const opened = new Map()
let closing = false

function readArgs(argv) {
  const own = [process.execPath, app.getAppPath()].map((p) => path.resolve(p).toLowerCase())
  const files = argv.filter((a) => !a.startsWith("-") && path.isAbsolute(a) && !own.includes(path.resolve(a).toLowerCase()) && fs.existsSync(a))
  return { action: MENU[argv.find((a) => Object.hasOwn(MENU, a))], files }
}
const first = readArgs(process.argv)
let startPath = first.action ? null : (first.files[0] ?? null)
// Extracting from the menu needs no window unless it takes a while, so the app comes and goes on its own.
let quiet = first.action === "here" || first.action === "folder"

// Explorer starts the app once per selected file. Those starts are gathered into one task.
const tasks = []
let pageReady = false
let taskTimer
// All selected parts of a split archive arrive here one by one, but they are one archive and it is unpacked once.
// The same part a second time is a new command.
const lately = new Map()
function isNews(action, file) {
  const key = `${action} ${engine.firstPart(file)}`
  const group = lately.get(key)
  if (engine.isPart(file) && group && !group.parts.has(file) && Date.now() - group.since < 10000) {
    group.parts.add(file)
    group.since = Date.now()
    return false
  }
  lately.set(key, { since: Date.now(), parts: new Set([file]) })
  return true
}
function collect(action, files) {
  if (action !== "pack") files = files.filter((file) => isNews(action, file)).map(engine.firstPart)
  if (!files.length) return
  if (tasks.at(-1)?.action === action) tasks.at(-1).files.push(...files)
  else tasks.push({ action, files })
  deliverSoon()
}
function deliverSoon() {
  clearTimeout(taskTimer)
  if (pageReady && tasks.length) taskTimer = setTimeout(() => tasks.splice(0).forEach((t) => win.webContents.send("shell-action", t)), 400)
}

// The page's settings, kept here too for what happens before there is a page.
const settingsFile = () => path.join(app.getPath("userData"), "settings.json")
function savedSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), "utf8"))
  } catch {
    return null
  }
}

let windowWanted = false
function openWindow() {
  if (windowWanted) return
  windowWanted = true
  app.whenReady().then(createWindow)
}

// Extracting from the Explorer menu starts at once, without a window. One is only opened for a job that
// takes a while or needs an answer. The page then gets the tasks that are left and joins the running job.
let early = null
async function extractEarly() {
  const settings = savedSettings()
  if (!settings) return openWindow()
  const { smart, keepOrigin, openAfter } = settings
  let patience
  try {
    while (tasks.length && !windowWanted) {
      const { action, files } = tasks[0]
      patience ??= setTimeout(openWindow, Number(app.commandLine.getSwitchValue("patience") || 800))
      const job = { archive: files[0], controller: new AbortController(), onProgress: null }
      early = job
      job.done = engine.extract(
        { archive: job.archive, dest: path.dirname(job.archive), overwrite: "rename", smart, own: action === "folder", keepOrigin },
        { signal: job.controller.signal, onProgress: (percent) => job.onProgress?.(percent) }
      )
      const dest = await job.done
      if (windowWanted) return
      early = null
      files.shift()
      if (files.length) continue
      tasks.shift()
      // From here on nothing is left for a window to show.
      if (!tasks.length) patience = clearTimeout(patience)
      if (openAfter) await app.whenReady().then(() => shell.openPath(dest))
      // Explorer may still be starting the app for more of the selected files.
      if (!tasks.length) await new Promise((resolve) => setTimeout(resolve, 400))
    }
  } catch {
    // The page asks for the password or shows what went wrong.
    return openWindow()
  } finally {
    clearTimeout(patience)
  }
  // Quitting before Electron has finished starting would leave the process hanging.
  await app.whenReady()
  if (windowWanted) return
  if (tasks.length) return extractEarly()
  app.releaseSingleInstanceLock()
  app.quit()
}
function extract(p, ctx) {
  const job = early
  if (job?.archive !== p.archive || p.password) return engine.extract(p, ctx)
  early = null
  job.onProgress = ctx.onProgress
  ctx.signal.addEventListener("abort", () => job.controller.abort())
  return job.done
}

function overlay() {
  return { color: "#00000000", symbolColor: nativeTheme.shouldUseDarkColors ? "#fafafa" : "#18181b", height: TITLE_BAR }
}

// The size and place from last time, unless that screen is gone.
function savedBounds() {
  const { x, y, width, height, maximized } = lastWindow()
  if (![x, y, width, height].every(Number.isInteger)) return {}
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea
  const visible = x < area.x + area.width - 80 && x + width > area.x + 80 && y >= area.y - 10 && y < area.y + area.height - 80
  return visible ? { x, y, width, height, maximized } : { maximized }
}

let showTimer
let startMaximized = false
function showWindow() {
  clearTimeout(showTimer)
  if (win.isDestroyed() || win.isVisible()) return
  // For the tests, so that their windows do not catch what the user is typing.
  if (app.commandLine.hasSwitch("inactive")) win.showInactive()
  else if (startMaximized) win.maximize()
  else win.show()
}

function createWindow() {
  nativeTheme.themeSource = savedSettings()?.theme ?? "system"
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
    if (quiet) showTimer = setTimeout(showWindow, 500)
    else showWindow()
  })
  win.on("close", (e) => {
    if (isBusy()) {
      e.preventDefault()
      askToStop()
      return
    }
    // The opened copies are deleted with the app, so changes in them are asked about first.
    if ([...opened.values()].some(isChanged)) {
      e.preventDefault()
      closing = true
      askAboutChanges()
      return
    }
    try {
      const now = win.getBounds()
      const pixels = Math.round(now.width * now.height * screen.getDisplayMatching(now).scaleFactor ** 2)
      fs.writeFileSync(boundsFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized(), pixels }))
    } catch {
      // Losing the window position is not worth stopping for.
    }
  })
  // The app can be done before its window was ever shown.
  win.on("closed", () => {
    clearTimeout(showTimer)
    clearTimeout(taskTimer)
  })
  win.on("focus", () => {
    win.flashFrame(false)
    askAboutChanges()
  })
  win.loadFile(PAGE)
}

let stopAsked = false
async function askToStop() {
  if (stopAsked) return
  stopAsked = true
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    title: "도토리",
    message: "아직 작업이 끝나지 않았습니다.",
    detail: "지금 닫으면 하던 작업을 그만둡니다.",
    buttons: ["계속하기", "그만두고 닫기"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  stopAsked = false
  if (response !== 1) return
  // The window goes when the jobs have cleaned up after themselves.
  leaving = true
  for (const j of jobs.values()) j.controller.abort()
  if (!isBusy()) leave()
}
function leave() {
  leaving = false
  if (!win.isDestroyed()) win.close()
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
    win.webContents.send("edited", news.map(([id, o]) => ({ id, name: path.basename(o.file), archive: o.archive, elsewhere: o.elsewhere })))
  }
}
async function answerChange({ id, save }, ctx) {
  const o = opened.get(id)
  if (!o) return
  const look = lookOf(o.file)
  try {
    if (save && o.elsewhere) {
      const dir = isTemp(o.archive) ? app.getPath("desktop") : path.dirname(o.archive)
      const { filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(dir, path.basename(o.file)) })
      if (!filePath) throw new engine.EngineError("CANCELLED", "저장하지 않았습니다.")
      await fsp.copyFile(o.file, filePath)
    } else if (save) await engine.replaceItem(o, ctx)
    o.look = look
  } catch (e) {
    closing = false
    // The archive may be gone or locked for good. The changes can still be saved somewhere else then.
    if (!["BUSY", "CANCELLED"].includes(e.code)) o.elsewhere = true
    throw e
  } finally {
    o.asking = false
    // Not saved after all, so the question stays.
    if (isChanged(o)) setImmediate(askAboutChanges)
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
  // The name on disk can differ from the one in the archive, and it decides what happens on opening.
  const [name] = await fsp.readdir(dest, { withFileTypes: true })
  if (!name?.isFile() || RUNNABLE.test(name.name)) throw new engine.EngineError("BLOCKED", "이 파일은 바로 열 수 없습니다. 먼저 압축을 풀어 주세요.")
  const file = path.join(dest, name.name)
  if (nested) return { archive: file }
  const info = await engine.openArchive(archive, password)
  // Changes can only go back into an archive that can be written. A joined name would be added next to the old one
  // instead of replacing it. In all other cases the changed file is offered to be saved somewhere else.
  const elsewhere = !info.writable || isTemp(archive) || item !== engine.joined(item)
  opened.set(path.basename(dest), { archive, item, file, elsewhere, format: info.type, password: info.encrypted ? password : undefined, look: lookOf(file), asking: false })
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

async function throwAway(file) {
  await shell.trashItem(file).catch(async (e) => {
    console.error("trash", e)
    throw new engine.EngineError("NO_BIN", `"${path.basename(file)}"을(를) 지우지 않았습니다. 이 위치에는 휴지통이 없거나 다른 프로그램이 쓰고 있습니다. 탐색기에서 지워 주세요.`)
  })
}

// Files being dragged out have to exist first, so they are extracted to a temporary folder.
let ready = { key: "", files: [] }
async function dragPrepare({ archive, items, base, keepOrigin, password }, ctx) {
  const stat = await fsp.stat(archive)
  const key = JSON.stringify([archive, stat.mtimeMs, stat.size, items, (await engine.openArchive(archive, password)).codepage])
  if (ready.key === key && ready.files.every((f) => fs.existsSync(f))) return ready.files
  const dest = await tempFolder("drag")
  await engine.extract({ archive, items, base, dest, keepOrigin, password }, ctx)
  let files = items.map((i) => path.join(dest, engine.joined(base ? i.slice(base.length + 1) : i)))
  // The engine changes names that Windows cannot have.
  if (!files.every((f) => engine.isInside(dest, f) && fs.existsSync(f))) files = (await fsp.readdir(dest)).map((n) => path.join(dest, n))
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
      path: startPath,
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
    if (quiet && !tasks.length) setImmediate(() => win.isDestroyed() || win.close())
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
    for (const file of files) await throwAway(file)
  },
  rename: (p) => engine.rename(p),
  makeFolder: (p) => engine.makeFolder(p),
  setTheme: ({ theme }) => {
    nativeTheme.themeSource = theme
    win.setTitleBarOverlay(overlay())
  },
  saveSettings: async (settings) => {
    if (JSON.stringify(savedSettings()) !== JSON.stringify(settings)) await fsp.writeFile(settingsFile(), JSON.stringify(settings))
  },
  setMica: ({ on }) => MICA && win.setBackgroundMaterial(on ? "mica" : "none"),
  extract,
  add: (p, ctx) => engine.add(p, ctx),
  remove: (p, ctx) => engine.remove(p, ctx),
  repair: (p, ctx) => engine.repair(p, ctx),
  // Only after everything in it was unpacked. All parts go together, and they can be taken back out of the bin.
  trashArchive: async ({ file }) => {
    for (const part of await engine.partsOf(file)) await throwAway(part)
  },
  passwords: () => passwords.names(),
  revealPassword: ({ id }) => passwords.reveal(id),
  addPassword: ({ name, password }) => passwords.add(name, password),
  removePassword: ({ id }) => passwords.remove(id),
  tryPasswords: async ({ file }, ctx) => {
    const saved = await passwords.all().catch(() => [])
    return saved.length ? engine.matchPassword({ archive: file, passwords: saved }, ctx) : null
  },
  firstParts: ({ files }) => [...new Set(files.map(engine.firstPart))],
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
  if (jobId) jobs.set(jobId, { name, controller })
  try {
    if (leaving && WRITING.has(name)) throw new engine.EngineError("CANCELLED", "작업을 취소했습니다.")
    const onProgress = (percent) => {
      if (event.sender.isDestroyed()) return
      event.sender.send("progress", { id: jobId, percent })
      win.setProgressBar(percent / 100)
    }
    const data = await handlers[name](payload, { signal: controller.signal, onProgress })
    // As text, because handing over a large object is copied field by field and takes several times longer.
    return { ok: true, json: JSON.stringify(data) }
  } catch (problem) {
    const e = engine.plainly(problem)
    if (!(e instanceof engine.EngineError)) console.error(name, e)
    const denied = e.code === "EPERM" || e.code === "EACCES"
    const message = e instanceof engine.EngineError ? e.message : denied ? "이 위치에 접근할 권한이 없습니다." : "작업을 끝내지 못했습니다."
    return { ok: false, code: e.code ?? "FAILED", message }
  } finally {
    if (jobId) {
      jobs.delete(jobId)
      if (leaving && !isBusy()) setImmediate(leave)
      if (!win.isDestroyed()) {
        win.setProgressBar(-1)
        if (!win.isFocused() && Date.now() - started > 3000) win.flashFrame(true)
      }
    }
  }
})
ipcMain.on("cancel", (_e, jobId) => jobs.get(jobId)?.controller.abort())
nativeTheme.on("updated", () => win && !win.isDestroyed() && win.setTitleBarOverlay(overlay()))

if (!app.requestSingleInstanceLock()) app.quit()
else {
  if (first.action) collect(first.action, first.files)
  app.on("second-instance", (_e, argv) => {
    const { action, files } = readArgs(argv)
    if (action) collect(action, files)
    if (!action) quiet = false
    if (!win) {
      if (!action) startPath = files[0] ?? startPath
      if (action !== "here" && action !== "folder") openWindow()
      return
    }
    if (win.isDestroyed()) return
    if (!action) showWindow()
    if (win.isMinimized()) win.restore()
    if (win.isVisible() && !app.commandLine.hasSwitch("inactive")) win.focus()
    if (!action && files.length) win.webContents.send("open-path", files[0])
  })
  // Reading the archive starts right away, so the list is ready by the time the window can show it.
  if (quiet && first.files.length) extractEarly()
  else openWindow()
  engine.engineInfo().catch(() => {})
  if (first.files.length && !first.action && fs.statSync(first.files[0]).isFile()) engine.openArchive(first.files[0]).catch(() => {})
  app.on("window-all-closed", () => {
    // A command from the Explorer menu that comes from now on starts the app anew.
    app.releaseSingleInstanceLock()
    app.quit()
  })
  app.on("quit", () => {
    try {
      if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // Another program still has one of the files open. Windows clears the temporary folder later.
    }
  })
}

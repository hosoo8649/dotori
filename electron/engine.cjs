// Talks to the installed 7-Zip command line (7z.exe). No Electron imports, so it can be tested with plain Node.
const { spawn } = require("node:child_process")
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const alzip = require("./alzip.cjs")
const rebuildZip = require("./repair.cjs")

const MAX_LEVEL = 9
const WRITABLE_TYPES = new Set(["zip", "7z", "tar", "wim"])
const OVERWRITE_FLAGS = { skip: "-aos", overwrite: "-aoa", rename: "-aou" }

class EngineError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// The installed app brings its own 7z.exe. NanaZip's console engine takes the same commands and adds formats and hashes,
// so it is used when present. A 7-Zip installed on the PC is the last choice, and the one used during development.
function locateEngine() {
  const nana = ["NanaZip.Universal.Console.exe", "NanaZipC.exe"]
  const alias = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "NanaZipC.exe")
  const roots = [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean)
  const candidates = [
    process.env.DOTORI_ENGINE,
    ...nana.map((exe) => path.join(__dirname, "..", "engine", exe)),
    alias,
    process.resourcesPath && path.join(process.resourcesPath, "7-zip", "7z.exe"),
    ...roots.map((root) => path.join(root, "7-Zip", "7z.exe")),
  ]
  // lstat, because app execution aliases are links that cannot be followed.
  return candidates.find((file) => file && fs.lstatSync(file, { throwIfNoEntry: false })) ?? null
}

function classifyFailure(text, code) {
  if (/Wrong password/i.test(text)) return new EngineError("WRONG_PASSWORD", "암호가 맞지 않습니다.")
  // With -so the question itself is not printed, only that nobody answered it.
  if (/Enter password|Break signaled/i.test(text)) return new EngineError("PASSWORD_REQUIRED", "암호가 필요합니다.")
  if (/Is not archive|Cannot open the file as/i.test(text))
    return new EngineError("NOT_ARCHIVE", "압축 파일이 아니거나 파일이 손상되었습니다.")
  if (/not enough space|disk is full|디스크 공간/i.test(text))
    return new EngineError("NO_SPACE", "디스크 공간이 부족합니다.")
  if (/Access is denied|액세스가 거부/i.test(text))
    return new EngineError("ACCESS", "이 위치에 접근할 권한이 없습니다.")
  if (/CRC Failed|Data Error|Headers Error|Unexpected end/i.test(text))
    return new EngineError("DAMAGED", "압축 파일의 일부가 손상되었습니다.")
  if (/Not implemented|Unsupported/i.test(text))
    return new EngineError("UNSUPPORTED", "7-Zip이 지원하지 않는 형식입니다.")
  const detail = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^(ERROR|WARNING|System ERROR)/i.test(l))[0]
  return new EngineError("FAILED", detail || `7-Zip 작업에 실패했습니다. (코드 ${code})`)
}

// raw gives the output back as bytes; limit stops the engine when a file turns out larger than its listing says.
function run([command, ...args], { password, passwordTwice = false, onProgress, signal, cwd, raw = false, limit = Infinity } = {}) {
  const exe = locateEngine()
  if (!exe) return Promise.reject(new EngineError("NO_7ZIP", "7-Zip이 설치되어 있지 않습니다."))
  return new Promise((resolve, reject) => {
    let shown = -1
    const child = spawn(exe, [command, "-sccUTF-8", "-scsUTF-8", ...(onProgress ? ["-bsp2"] : []), ...args], { windowsHide: true, cwd })
    let size = 0
    const out = []
    const err = []
    const abort = () => child.kill()
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()
    child.stdout.on("data", (chunk) => {
      size += chunk.length
      if (size > limit) child.kill()
      else out.push(chunk)
    })
    // Progress goes to stderr so it never mixes with results on stdout.
    child.stderr.on("data", (chunk) => {
      err.push(chunk)
      const hits = onProgress && [...chunk.toString("latin1").matchAll(/(?:^|[\r\n\b])\s*(\d{1,3})%/g)]
      const percent = hits?.length ? Math.min(100, Number(hits.at(-1)[1])) : shown
      if (percent !== shown) onProgress((shown = percent))
    })
    child.on("error", (e) => reject(new EngineError("FAILED", e.message)))
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort)
      if (signal?.aborted) return reject(new EngineError("CANCELLED", "작업을 취소했습니다."))
      if (size > limit) return reject(new EngineError("TOO_BIG", "미리 보기에는 너무 큰 파일입니다."))
      if (raw && code === 0) return resolve(Buffer.concat(out))
      const stdout = Buffer.concat(out).toString("utf8")
      const stderr = Buffer.concat(err).toString("utf8")
      if (code === 0) return resolve(stdout)
      reject(classifyFailure(`${stdout}\n${stderr}`, code))
    })
    // The password goes through stdin, never the command line, where other programs could read it.
    child.stdin.on("error", () => {})
    child.stdin.end(password ? `${password}\n`.repeat(passwordTwice ? 2 : 1) : "")
  })
}

async function withListFile(lines, fn) {
  if (lines.some((l) => /[\r\n]/.test(l))) throw new EngineError("BAD_NAME", "지원하지 않는 파일 이름이 있습니다.")
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "dotori-list-"))
  const file = path.join(dir, "list.txt")
  try {
    await fsp.writeFile(file, lines.map((l) => `"${l}"`).join("\r\n"), "utf8")
    return await fn(`@${file}`)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

function parseBlock(lines) {
  const block = {}
  for (const line of lines) {
    const at = line.indexOf(" = ")
    if (at > 0) block[line.slice(0, at)] ??= line.slice(at + 3)
    else if (line.endsWith(" =")) block[line.slice(0, -2)] ??= ""
  }
  return block
}

const toNumber = (v) => (v === undefined || v === "" ? null : Number(v))
const toDate = (v) => (v ? v.slice(0, 19).replace(" ", "T") : null)

function parseListing(text, archivePath) {
  const lines = text.split(/\r?\n/)
  const split = lines.indexOf("----------")
  const headerStart = lines.indexOf("--")
  const header = parseBlock(lines.slice(headerStart + 1, split < 0 ? undefined : split))
  const entries = []
  let entry = null
  // One pass with no temporary objects, because an archive can hold hundreds of thousands of files.
  for (let i = split < 0 ? lines.length : split + 1; i < lines.length; i++) {
    const line = lines[i]
    const at = line.indexOf(" = ")
    if (at < 0) continue
    const value = line.slice(at + 3)
    const key = line.slice(0, at)
    if (key === "Path" || !entry) {
      entry = { path: "", folder: false, size: null, packed: null, modified: null, created: null, attributes: null, encrypted: false, crc: null, method: null, comment: null }
      entries.push(entry)
    }
    if (!value) continue
    switch (key) {
      case "Path":
        entry.path = value.includes("/") ? value.replaceAll("/", "\\") : value
        break
      case "Folder":
        entry.folder ||= value === "+"
        break
      case "Size":
        entry.size ??= Number(value)
        break
      case "Packed Size":
        entry.packed ??= Number(value)
        break
      case "Modified":
        entry.modified ??= toDate(value)
        break
      case "Created":
        entry.created ??= toDate(value)
        break
      case "Attributes":
        entry.attributes ??= value
        entry.folder ||= value[0] === "D"
        break
      case "Encrypted":
        entry.encrypted ||= value === "+"
        break
      case "CRC":
        entry.crc ??= value
        break
      case "Method":
        entry.method ??= value
        break
      case "Comment":
        entry.comment ??= value
    }
  }
  // Formats that hold one file may not store its name.
  for (const e of entries) e.path ||= path.basename(archivePath, path.extname(archivePath))
  const type = (header.Type || "").toLowerCase()
  return {
    path: archivePath,
    type,
    physicalSize: toNumber(header["Physical Size"]),
    method: header.Method || null,
    solid: header.Solid === "+",
    comment: header.Comment || null,
    writable: WRITABLE_TYPES.has(type) && !header.Volumes,
    encrypted: entries.some((e) => e.encrypted),
    parts: type === "split" || Boolean(header.Volumes) || header.Multivolume === "+",
    entries,
  }
}

// Old ZIP files do not say how their names are written, so the user can choose. Kept per file until the app closes.
const CODEPAGES = new Set(["949", "932", "936", "950", "65001"])
const codepages = new Map()
function setCodepage({ file, codepage }) {
  if (!codepage) codepages.delete(file)
  else if (CODEPAGES.has(codepage)) codepages.set(file, codepage)
  else throw new EngineError("BAD_REQUEST", "알 수 없는 글자 방식입니다.")
}
const nameArgs = (archive) => (codepages.has(archive) ? [`-mcp=${codepages.get(archive)}`] : [])

const alzipJob = (command, job, ctx) =>
  alzip.run(command, job, ctx).catch((e) => {
    throw new EngineError(e.code, e.message)
  })

let lastListing = null
// Opening, extracting and renaming all need the listing, so the last one is kept until the file changes.
async function openArchive(file, password) {
  const stat = await fsp.stat(file).catch(() => {
    throw new EngineError("NOT_FOUND", "파일을 찾을 수 없습니다.")
  })
  const codepage = codepages.get(file) ?? null
  const key = `${file}|${stat.mtimeMs}|${stat.size}|${codepage}`
  // A listing that needed a password is only given back for that same password.
  if (lastListing?.key === key && (lastListing.password === undefined || lastListing.password === password)) return lastListing.result
  const read = async () => {
    const alz = await alzip.typeOf(file)
    if (alz) {
      const list = await alzipJob("list", { file, type: alz })
      return { ...list, path: file, type: alz, alzip: true, comment: null, codepage: null, writable: false, encrypted: list.entries.some((e) => e.encrypted), parts: list.volumes > 1 }
    }
    const info = parseListing(await run(["l", "-slt", ...nameArgs(file), "--", file], { password }), file)
    // Writing would mix two ways of storing names in one file.
    return { ...info, codepage, writable: info.writable && !codepage }
  }
  const mine = { key, password, result: read() }
  lastListing = mine
  try {
    const info = await mine.result
    // The other parts of a split archive can change without this file changing.
    if (info.parts && lastListing === mine) lastListing = null
    return info
  } catch (e) {
    if (lastListing === mine) lastListing = null
    throw e
  }
}

// Every file of an archive that was saved in several parts, so that all of them can be thrown away together.
async function partsOf(file) {
  const { dir, base } = path.parse(file)
  const numbered = [
    [/\.\d{3}$/, /^\.\d{3}$/],
    [/\.part\d+\.rar$/i, /^\.part\d+\.rar$/i],
    [/\.vol\d+\.egg$/i, /^\.vol\d+\.egg$/i],
  ]
  // These names do not tell whether there are more parts, only the archive does.
  const plain = [
    [/\.alz$/i, /^\.(alz|[a-z]\d\d)$/i],
    [/\.zip$/i, /^\.(zip|z\d\d)$/i],
    [/\.rar$/i, /^\.(rar|r\d\d)$/i],
  ]
  const fits = ([own]) => own.test(base)
  const rule = numbered.find(fits) ?? ((await openArchive(file).catch(() => null))?.parts && plain.find(fits))
  if (!rule) return [file]
  const stem = base.replace(rule[0], "")
  const names = (await fsp.readdir(dir)).filter((n) => n.toLowerCase().startsWith(stem.toLowerCase()) && rule[1].test(n.slice(stem.length)))
  return names.map((n) => path.join(dir, n))
}

const isInside = (parent, child) => {
  const rel = path.relative(parent, child)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

async function freeName(target) {
  const { dir, name, ext } = path.parse(target)
  for (let n = 1; ; n++) {
    const candidate = path.join(dir, `${name}_${n}${ext}`)
    if (!fs.existsSync(candidate)) return candidate
  }
}

// Macs store 한 as ㅎ+ㅏ+ㄴ, which Windows shows as split-up letters.
const joined = (name) => name.normalize("NFC")

// Copies or moves src to dst, merging folders and applying the overwrite rule to files.
async function transferInto(src, dst, { overwrite, move, signal, join = false }) {
  if (signal?.aborted) throw new EngineError("CANCELLED", "작업을 취소했습니다.")
  const srcStat = await fsp.lstat(src)
  const dstStat = await fsp.lstat(dst).catch(() => null)
  if (srcStat.isDirectory()) {
    if (dstStat && !dstStat.isDirectory()) throw new EngineError("CONFLICT", `같은 이름의 파일이 있습니다: ${path.basename(dst)}`)
    await fsp.mkdir(dst, { recursive: true })
    for (const name of await fsp.readdir(src)) await transferInto(path.join(src, name), path.join(dst, join ? joined(name) : name), { overwrite, move, signal, join })
    // Skipped files stay in the source, so only an empty folder is removed.
    if (move) await fsp.rmdir(src).catch(() => {})
    return
  }
  if (dstStat) {
    if (overwrite === "skip") return
    if (overwrite === "rename") dst = await freeName(dst)
    else if (dstStat.isDirectory()) throw new EngineError("CONFLICT", `같은 이름의 폴더가 있습니다: ${path.basename(dst)}`)
  }
  if (move) {
    try {
      return await fsp.rename(src, dst)
    } catch (e) {
      if (e.code !== "EXDEV") throw e
    }
  }
  await fsp.copyFile(src, dst)
  if (move) await fsp.rm(src)
}

const archiveStem = (file) =>
  path.basename(file).replace(/\.\d{3}$/, "").replace(/(\.tar)?\.[^.]+$/i, "").replace(/[. ]+$/, "") || "압축 풀기"

// Smart extraction: a single top-level item goes straight to dest, anything else gets its own folder.
const needsFolder = (entries) => new Set(entries.map((e) => e.path.split("\\")[0])).size > 1
async function ownFolder(archive, dest, overwrite) {
  const folder = path.join(dest, archiveStem(archive))
  return overwrite === "rename" && fs.existsSync(folder) ? freeName(folder) : folder
}

// Tries the password on one locked file first, because a wrong one would otherwise leave empty files behind.
async function checkPassword({ entries, solid }, archive, password, ctx) {
  const files = entries.filter((e) => e.encrypted && !e.folder && e.size > 0)
  // The first one is reached soonest in a solid archive, the smallest one is quickest in others.
  const locked = solid || !files.length ? files[0] : files.reduce((a, b) => (b.packed < a.packed ? b : a))
  if (locked) await withListFile([locked.path], (list) => run(["t", archive, "-y", "-spd", ...nameArgs(archive), list], { password, signal: ctx.signal }))
}

// items are paths inside the archive; base is the folder being viewed, which is stripped from the result.
// own always makes a folder named after the archive. Returns the folder the files ended up in.
async function extract({ archive, items = [], base = "", dest, overwrite = "rename", smart = false, own = false, keepOrigin = true, password }, ctx = {}) {
  const flag = OVERWRITE_FLAGS[overwrite]
  if (!flag) throw new EngineError("BAD_REQUEST", "알 수 없는 덮어쓰기 방식입니다.")
  const info = await openArchive(archive, password)
  const { entries } = info
  if (!info.alzip) await checkPassword(info, archive, password, ctx)
  if (!items.length && (own || (smart && needsFolder(entries)))) dest = await ownFolder(archive, dest, overwrite)
  await fsp.mkdir(dest, { recursive: true })
  const unpack = (target, list) =>
    run(["x", archive, `-o${target}`, "-y", flag, "-spd", ...nameArgs(archive), ...(keepOrigin ? ["-snz"] : []), ...(list ? [list] : [])], { password, ...ctx })
  const origin = info.alzip && keepOrigin ? await originOf(archive) : null
  const unpackAlzip = (target) => alzipJob("extract", { file: archive, type: info.type, items, dest: target, password, origin }, ctx)
  const unpackItems = (target) => (info.alzip ? unpackAlzip(target) : items.length ? withListFile(items, (list) => unpack(target, list)) : unpack(target))
  const join = entries.some((e) => e.path !== joined(e.path))
  if (!base && !join && !info.alzip) await unpackItems(dest)
  else {
    const staging = await fsp.mkdtemp(path.join(dest, ".dotori-"))
    try {
      await unpackItems(staging)
      const root = path.join(staging, base)
      for (const name of await fsp.readdir(root)) await transferInto(path.join(root, name), path.join(dest, join ? joined(name) : name), { overwrite, move: true, signal: ctx.signal, join })
    } finally {
      await fsp.rm(staging, { recursive: true, force: true })
    }
  }
  return dest
}

// The bytes of one file, without writing it to disk.
async function readItem({ archive, item, password, limit }, ctx = {}) {
  const alz = await alzip.typeOf(archive)
  if (alz) return Buffer.from(await alzipJob("read", { file: archive, type: alz, item, password, limit }, ctx))
  return withListFile([item], (list) => run(["x", archive, "-so", "-y", "-spd", ...nameArgs(archive), list], { password, raw: true, limit, signal: ctx.signal }))
}

let infoCache
let infoPending
const engineInfo = () => (infoPending ??= readInfo().finally(() => (infoPending = null)))
// What the engine can do, read from its own report, so a different engine changes the choices on screen.
async function readInfo() {
  const exe = locateEngine()
  if (!exe) return null
  if (infoCache?.exe === exe) return infoCache
  const text = await run(["i"])
  const title = text.match(/^(.*?)\s+(\d+\.\d[\w.]*)/m)
  const section = (name) => text.split(new RegExp(`^${name}:\\r?\\n`, "m"))[1]?.split(/\r?\n\r?\n/)[0].split(/\r?\n/) ?? []
  const formats = []
  for (const line of section("Formats")) {
    const m = line.match(/^\s*\d*\s+([A-Z.]{8,})\S*\s+(?:\S*\.\S*\d\s+)?(\S+)\s/)
    if (m && m[2] !== "Hash") formats.push({ name: m[2].toLowerCase(), create: m[1][0] === "C", single: m[1][1] === "K" })
  }
  const hashers = section("Hashers").map((l) => l.trim().split(/\s+/).at(-1)).filter(Boolean)
  const sfx = fs.existsSync(path.join(path.dirname(exe), "7z.sfx"))
  infoCache = { exe, name: title?.[1].trim() ?? "7-Zip", version: title?.[2] ?? "", formats, hashers, sfx }
  return infoCache
}

// Returns the path of the archive. unique gives a new archive another name when its name is taken.
async function add({ archive, files, format, level = 5, password, encryptNames = false, volume, sfx = false, create = false, unique = false, cwd }, ctx = {}) {
  const { dir, name, ext } = path.parse(archive)
  for (let n = 1; unique && (fs.existsSync(archive) || fs.existsSync(`${archive}.001`)); n++) archive = path.join(dir, `${name}_${n}${ext}`)
  if (create && (fs.existsSync(archive) || fs.existsSync(`${archive}.001`))) throw new EngineError("EXISTS", "같은 이름의 압축 파일이 이미 있습니다.")
  if (!files?.length) throw new EngineError("BAD_REQUEST", "추가할 파일이 없습니다.")
  const info = await engineInfo()
  const spec = info?.formats.find((f) => f.name === format && f.create)
  if (!spec) throw new EngineError("UNSUPPORTED", "이 형식으로는 압축할 수 없습니다.")
  if (!cwd && files.some((f) => isInside(f, archive))) throw new EngineError("CONFLICT", "압축 파일을 자기 자신 안에 넣을 수 없습니다.")
  if (password && format !== "zip" && format !== "7z") throw new EngineError("UNSUPPORTED", "이 형식은 암호를 지원하지 않습니다.")
  // Programs do not agree on how other letters are turned into a ZIP password, so 7-Zip refuses them.
  if (password && format === "zip" && /[^\x20-\x7e]/.test(password)) throw new EngineError("BAD_PASSWORD", "ZIP 암호에는 영문, 숫자, 기호만 쓸 수 있습니다. 한글 암호를 쓰려면 7Z 형식을 골라 주세요.")
  if (volume && !/^\d+[kmg]$/.test(volume)) throw new EngineError("BAD_REQUEST", "분할 크기가 올바르지 않습니다.")
  const pack = async (target, type, list) => {
    const args = [target, `-t${type}`, "-spd", "-y"]
    if (type !== "tar" && type !== "wim") args.push(`-mx=${Math.min(MAX_LEVEL, Math.max(0, Number(level) || 0))}`)
    if (type === format) {
      if (password) args.push("-p", ...(format === "zip" ? ["-mem=AES256"] : encryptNames ? ["-mhe=on"] : []))
      if (volume) args.push(`-v${volume}`)
      if (sfx && format === "7z" && info.sfx) args.push("-sfx7z.sfx")
    }
    await withListFile(list, (file) => run(["a", ...args, file], { password, passwordTwice: true, cwd, ...ctx }))
  }
  // gzip, xz and similar hold one file, so several files or a folder are packed into a tar first.
  if (!spec.single || (files.length === 1 && (await fsp.stat(files[0])).isFile())) {
    await pack(archive, format, files)
    return archive
  }
  const staging = await fsp.mkdtemp(path.join(os.tmpdir(), "dotori-tar-"))
  try {
    const tar = path.join(staging, `${archiveStem(archive)}.tar`)
    await pack(tar, "tar", files)
    await pack(archive, format, [tar])
    return archive
  } finally {
    await fsp.rm(staging, { recursive: true, force: true })
  }
}

// Puts a changed copy of one file back in its place in the archive.
async function replaceItem({ archive, item, file, format, password }, ctx = {}) {
  if (!fs.existsSync(archive)) throw new EngineError("NOT_FOUND", "원래 압축 파일을 찾을 수 없습니다.")
  const stage = await fsp.mkdtemp(path.join(os.tmpdir(), "dotori-save-"))
  try {
    const copy = path.join(stage, item)
    if (!isInside(stage, copy)) throw new EngineError("BAD_NAME", "사용할 수 없는 이름입니다.")
    await fsp.mkdir(path.dirname(copy), { recursive: true })
    await fsp.copyFile(file, copy).catch((e) => {
      throw ["EBUSY", "EPERM", "EACCES"].includes(e.code) ? new EngineError("BUSY", "다른 프로그램이 파일을 쓰고 있습니다. 그 프로그램에서 파일을 닫은 뒤 다시 저장해 주세요.") : e
    })
    await add({ archive, files: [item], format, password, cwd: stage }, ctx)
  } finally {
    await fsp.rm(stage, { recursive: true, force: true })
  }
}

// Returns [{ name, size, values: { SHA256: "..." } }] for files on disk.
async function hash({ files }, ctx = {}) {
  const text = await withListFile(files, (list) => run(["h", "-scrc*", "-spd", list], ctx))
  const lines = text.split(/\r?\n/)
  const first = lines.findIndex((l) => /^-{8,} -/.test(l))
  if (first < 1) throw new EngineError("FAILED", "해시 결과를 읽지 못했습니다.")
  const columns = [...lines[first].matchAll(/-+/g)].map((m) => [m.index, m.index + m[0].length])
  const cell = (line, [from, to]) => line.slice(from, to).trim()
  const names = columns.slice(0, -2).map((c) => cell(lines[first - 1], c))
  const rows = []
  for (const line of lines.slice(first + 1)) {
    if (/^-{8,} -/.test(line)) break
    const values = Object.fromEntries(names.map((n, i) => [n, cell(line, columns[i]).toLowerCase()]))
    const size = cell(line, columns.at(-2))
    if (size) rows.push({ name: line.slice(columns.at(-1)[0]).trim(), size: Number(size), values })
  }
  return rows
}

function checkName(name) {
  if (!name?.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /[. ]$/.test(name)) throw new EngineError("BAD_NAME", "사용할 수 없는 이름입니다.")
}

async function rename({ archive, item, name, password }, ctx = {}) {
  checkName(name)
  const parent = archive ? path.win32.dirname(item) : path.dirname(item)
  const target = parent === "." ? name : path.join(parent, name)
  if (archive) {
    const { entries } = await openArchive(archive, password)
    if (entries.some((e) => e.path.toLowerCase() === target.toLowerCase() && e.path !== item)) throw new EngineError("CONFLICT", "같은 이름이 이미 있습니다.")
    await run(["rn", "-spd", "--", archive, item, target], { password, ...ctx })
  } else {
    if (fs.existsSync(target) && target.toLowerCase() !== item.toLowerCase()) throw new EngineError("CONFLICT", "같은 이름이 이미 있습니다.")
    await fsp.rename(item, target)
  }
}

async function makeFolder({ dir, name }) {
  checkName(name)
  await fsp.mkdir(path.join(dir, name)).catch((e) => {
    throw e.code === "EEXIST" ? new EngineError("CONFLICT", "같은 이름이 이미 있습니다.") : new EngineError("ACCESS", "이 위치에 폴더를 만들 수 없습니다.")
  })
}

async function remove({ archive, items, password }, ctx = {}) {
  if (!items?.length) throw new EngineError("BAD_REQUEST", "삭제할 항목이 없습니다.")
  await withListFile(items, (list) => run(["d", archive, "-spd", "-y", list], { password, ...ctx }))
}

async function test({ archive, password }, ctx = {}) {
  const alz = await alzip.typeOf(archive)
  if (alz) return void (await alzipJob("test", { file: archive, type: alz, password }, ctx))
  await run(["t", archive, "-y"], { password, ...ctx })
}

// The first of these passwords that opens the archive, or null.
async function matchPassword({ archive, passwords }, ctx = {}) {
  const alz = await alzip.typeOf(archive)
  if (alz) return alzipJob("match", { file: archive, type: alz, passwords }, ctx)
  for (const password of passwords) {
    try {
      await checkPassword(await openArchive(archive, password), archive, password, ctx)
      return password
    } catch (e) {
      if (e.code !== "WRONG_PASSWORD") throw e
    }
  }
  return null
}

// What Windows wrote on a downloaded file. It has to go along to whatever comes out of that file.
const originOf = (file) => fsp.readFile(`${file}:Zone.Identifier`).catch(() => null)

// Saves the files of a damaged ZIP that are still whole into a new ZIP next to it.
async function repair({ archive }, ctx = {}) {
  const { dir, name } = path.parse(archive)
  const stage = await fsp.mkdtemp(path.join(dir, ".dotori-")).catch(() => {
    throw new EngineError("ACCESS", "이 위치에 파일을 만들 권한이 없습니다. 압축 파일을 다른 폴더로 옮긴 뒤 다시 해 주세요.")
  })
  try {
    const copy = path.join(stage, "repaired.zip")
    const { files, lost } = await rebuildZip(archive, copy, ctx).catch((e) => {
      throw ctx.signal?.aborted ? new EngineError("CANCELLED", "작업을 취소했습니다.") : e.code === "ENOSPC" ? new EngineError("NO_SPACE", "디스크 공간이 부족합니다.") : e
    })
    let saved = files.filter((f) => !f.folder).length
    if (!saved) throw new EngineError("DAMAGED", "살릴 수 있는 파일을 찾지 못했습니다.")
    // Rarer ways of packing are checked by the engine, one file at a time.
    const doubtful = files.some((f) => !f.checked && !f.locked) ? (await openArchive(copy)).entries.filter((_, i) => !files[i].checked && !files[i].locked) : []
    for (const { path: item } of doubtful) {
      try {
        await withListFile([item], (list) => run(["t", copy, "-y", "-spd", list], { signal: ctx.signal }))
      } catch (e) {
        if (e.code === "CANCELLED") throw e
        await remove({ archive: copy, items: [item] }, ctx)
        lost.push(item)
        saved--
      }
    }
    if (!saved) throw new EngineError("DAMAGED", "살릴 수 있는 파일을 찾지 못했습니다.")
    const origin = await originOf(archive)
    if (origin) await fsp.writeFile(`${copy}:Zone.Identifier`, origin)
    let target = path.join(dir, `${name} (복구됨).zip`)
    if (fs.existsSync(target)) target = await freeName(target)
    await fsp.rename(copy, target)
    return { archive: target, saved, lost, locked: files.filter((f) => f.locked).length }
  } finally {
    await fsp.rm(stage, { recursive: true, force: true })
  }
}

async function transferFiles({ files, dest, overwrite = "rename", move = false }, ctx = {}) {
  await fsp.mkdir(dest, { recursive: true })
  for (const [i, file] of files.entries()) {
    const target = path.join(dest, path.basename(file))
    const same = path.relative(file, target) === ""
    if (same && move) continue
    if (!same && isInside(file, dest)) throw new EngineError("CONFLICT", "폴더를 자기 자신 안으로 옮길 수 없습니다.")
    if (same) await transferInto(file, await freeName(target), { overwrite: "rename", move: false, signal: ctx.signal })
    else await transferInto(file, target, { overwrite, move, signal: ctx.signal })
    ctx.onProgress?.(Math.round(((i + 1) / files.length) * 100))
  }
}

const localIso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)

async function listDir(dir) {
  if (!dir) {
    const letters = [..."CDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`)
    const found = await Promise.all(letters.map((d) => fsp.access(d).then(() => d, () => null)))
    return found.filter(Boolean).map((d) => ({ path: d, name: d.slice(0, 2), folder: true, size: null, modified: null, created: null, hidden: false }))
  }
  const names = await fsp.readdir(dir, { withFileTypes: true }).catch((e) => {
    if (e.code === "ENOENT") throw new EngineError("NOT_FOUND", "폴더를 찾을 수 없습니다.")
    throw new EngineError("ACCESS", "이 폴더를 열 권한이 없습니다.")
  })
  const rows = await Promise.all(
    names.map(async (d) => {
      const full = path.join(dir, d.name)
      const s = await fsp.stat(full).catch(() => null)
      if (!s) return null
      return {
        path: full,
        name: d.name,
        folder: s.isDirectory(),
        size: s.isDirectory() ? null : s.size,
        modified: localIso(s.mtime),
        created: localIso(s.birthtime),
      }
    })
  )
  return rows.filter((r) => r && r.name.toLowerCase() !== "desktop.ini")
}

module.exports = { EngineError, joined, locateEngine, engineInfo, partsOf, setCodepage, openArchive, readItem, extract, add, replaceItem, remove, test, matchPassword, repair, hash, rename, makeFolder, transferFiles, listDir, isInside }

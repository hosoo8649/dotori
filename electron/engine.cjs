// Talks to the installed 7-Zip command line (7z.exe). No Electron imports, so it can be tested with plain Node.
const { execFile, spawn } = require("node:child_process")
const crypto = require("node:crypto")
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

const NO_SPACE = "디스크 공간이 부족합니다. 공간을 비우거나 다른 드라이브에서 다시 해 주세요."
const TOO_BIG = "이 드라이브에는 4GB가 넘는 파일을 저장할 수 없습니다. 다른 드라이브를 고르거나, 압축할 때 여러 개로 나눠 주세요."
const LOCKED = "쓰기 금지된 드라이브입니다. 다른 곳에서 다시 해 주세요."
const GONE_NOW = "드라이브나 네트워크 폴더와 연결이 끊겼습니다. 다시 연결한 뒤 해 주세요."
const GONE = /device is not (ready|connected)|No media in drive|I\/O device error|network (path was not found|name (cannot be found|is no longer available)|location cannot be reached|resource or device is no longer)|unexpected network error|장치가 (준비|연결)되지 않|드라이브에 미디어가|I\/O 장치 오류|네트워크 (경로|이름|위치)를 찾|네트워크 (이름|리소스나 장치)을? 더 이상|예기치 않은 네트워크/i

// What Windows refuses outside the engine, for example while files are copied, said the same way.
const PLAINLY = { ENOSPC: ["NO_SPACE", NO_SPACE], EFBIG: ["FILE_TOO_BIG", TOO_BIG], EROFS: ["ACCESS", LOCKED], EIO: ["GONE", GONE_NOW], ENXIO: ["GONE", GONE_NOW], ENETUNREACH: ["GONE", GONE_NOW] }
const plainly = (e) => (Object.hasOwn(PLAINLY, e?.code) && !(e instanceof EngineError) ? new EngineError(...PLAINLY[e.code]) : e)
const clear = (job) => (...args) => job(...args).catch((e) => { throw plainly(e) })

// What the engine says went wrong. Names are left out, because a file can be called "Wrong password.txt". Those of the
// files that had an error come back in files, and whole tells whether the error was about the archive and not one file.
const isPath = (t) => /^([A-Za-z]:\\|\\\\)/.test(t)
function reasons(text) {
  const said = []
  const files = []
  let whole = false
  let block = null
  for (const line of text.split(/\r?\n|[\r\b]+/)) {
    const [, head, rest] = line.match(/(?:^|\s)((?:System |Open )?(?:ERROR|WARNING)S?(?: for files)?): ?(.*)$/) ?? []
    let parts = (head ? rest : block ? line : "").trim().split(" : ")
    if (head && (!rest.trim() || (parts.length === 1 && isPath(parts[0])))) {
      block = head
      whole ||= head === "ERRORS"
      continue
    }
    if (!head && /^(Enter password|Break signaled)/.test(line)) said.push(line)
    if (!head && !line.trim()) block = null
    if (!parts[0]) continue
    if (parts.length > 1) {
      if (isPath(parts[0]) || (!head && block.endsWith("files"))) parts = parts.slice(1)
      else files.push(parts.pop())
    }
    said.push(parts.join(" : "))
  }
  return { said, files, whole }
}

function classifyFailure(output, code) {
  const { said, files, whole } = reasons(output)
  const text = said.length ? said.join("\n") : output
  // The engine has been through the whole archive when it counts the errors. Otherwise its last file may be cut off.
  const finished = (code === 1 || code === 2) && /^(Archives with (Errors|Warnings): \d|Everything is Ok)/m.test(output)
  const e = ((c, message) => new EngineError(c, message))(...kindOf(text, said, code))
  return Object.assign(e, { finished: finished && !["NO_SPACE", "FILE_TOO_BIG", "GONE"].includes(e.code), broken: whole ? [] : files })
}
function kindOf(text, said, code) {
  if (/Wrong password/i.test(text)) return ["WRONG_PASSWORD", "암호가 맞지 않습니다."]
  // With -so the question itself is not printed, only that nobody answered it.
  if (/Enter password|Break signaled/i.test(text)) return ["PASSWORD_REQUIRED", "암호가 필요합니다."]
  if (/Is not archive|Cannot open the file as/i.test(text)) return ["NOT_ARCHIVE", "압축 파일이 아니거나 파일이 손상되었습니다."]
  if (/file size exceeds the limit|파일 크기가 허용되는 한도/i.test(text)) return ["FILE_TOO_BIG", TOO_BIG]
  if (/not enough space|disk is full|디스크 공간|디스크가 가득/i.test(text)) return ["NO_SPACE", NO_SPACE]
  if (/write protected|쓰기 방지/i.test(text)) return ["ACCESS", LOCKED]
  if (GONE.test(text)) return ["GONE", GONE_NOW]
  if (/Access is denied|액세스가 거부/i.test(text)) return ["ACCESS", "이 위치에 접근할 권한이 없습니다."]
  if (/CRC Failed|Data Error|Headers Error|Unexpected end/i.test(text)) return ["DAMAGED", "압축 파일의 일부가 손상되었습니다."]
  if (/Not implemented|Unsupported/i.test(text)) return ["UNSUPPORTED", "7-Zip이 지원하지 않는 형식입니다."]
  return ["FAILED", `7-Zip 작업에 실패했습니다. (${said[0] || `코드 ${code}`})`]
}

// Windows takes names that differ only in upper and lower case for the same one, archives do not. With this the engine
// touches only the one that was meant.
const EXACT = "-ssc"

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
      reject(Object.assign(classifyFailure(`${stdout}\n${stderr}`, code), { exit: code, output: stdout }))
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
  let links = false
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
        links ||= /^[A-Z_.]*L|(^| )l[rwxst-]{9}/i.test(value) && !/^[a-z]/.test(value)
        break
      case "Symbolic Link":
      case "Hard Link":
        links = true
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
    links,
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
    throw new EngineError(e.code, e.code === "NO_SPACE" ? NO_SPACE : e.message)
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

// How the parts of a split archive are named: what the name ends in, and the ending of part n, counted from 0.
const digits = (n, width) => String(n).padStart(width, "0")
const NUMBERED = [
  [/\.(\d{3})$/, (n) => `.${digits(n + 1, 3)}`],
  [/\.part(\d+)\.rar$/i, (n, width) => `.part${digits(n + 1, width)}.rar`],
  [/\.vol(\d+)\.egg$/i, (n, width) => `.vol${digits(n + 1, width)}.egg`],
]
// These do not tell from the name whether there are more parts, only the archive does. The given file comes on top.
const lettered = (first) => (n) => `.${String.fromCharCode(first.charCodeAt(0) + Math.floor(n / 100))}${digits(n % 100, 2)}`
const PLAIN = [
  [/\.alz$/i, lettered("a")],
  [/\.zip$/i, (n) => `.z${digits(n + 1, 2)}`],
  [/\.rar$/i, lettered("r")],
]

// Every file of an archive that was saved in several parts, so that all of them can be thrown away together.
// Only parts that follow on each other count, because other files can have similar names.
async function partsOf(file) {
  const { dir, base } = path.parse(file)
  const fits = ([ending]) => ending.test(base)
  const numbered = NUMBERED.find(fits)
  const rule = numbered ?? ((await openArchive(file).catch(() => null))?.parts && PLAIN.find(fits))
  if (!rule) return [file]
  const [ending, name] = rule
  const { index, 1: number } = base.match(ending)
  const parts = numbered ? [] : [file]
  for (let n = 0; ; n++) {
    const part = path.join(dir, base.slice(0, index) + name(n, number?.length))
    if (!fs.existsSync(part)) break
    parts.push(part)
  }
  return parts.length ? parts : [file]
}

const isPart = (file) => NUMBERED.some(([ending]) => ending.test(file))

// A split archive is opened by its first part. Any other part leads to that one, so that it is not unpacked once per part.
function firstPart(file) {
  const { dir, base } = path.parse(file)
  const rule = NUMBERED.find(([ending]) => ending.test(base))
  if (!rule) return file
  const { index, 1: number } = base.match(rule[0])
  const first = path.join(dir, base.slice(0, index) + rule[1](0, number.length))
  return Number(number) > 1 && fs.existsSync(first) ? first : file
}

// Whether file is one of these, also when it is reached by another way.
async function isSameFile(file, others) {
  const near = others.filter((o) => path.basename(o).toLowerCase() === path.basename(file).toLowerCase())
  if (!near.length) return false
  if (near.some((o) => o.toLowerCase() === path.resolve(file).toLowerCase())) return true
  const id = async (f) => fsp.stat(f, { bigint: true }).then(({ dev, ino }) => `${dev} ${ino}`, () => f)
  return (await Promise.all(near.map(id))).includes(await id(file))
}

const isInside = (parent, child) => {
  const rel = path.relative(parent, child)
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const FOUR_GB = 2 ** 32
// A FAT32 drive takes no file of 4 GB, but the engine and Windows call it full then. Whether it is that is found out by
// trying, which takes no time, because nothing is written.
async function orTooBig(problem, dir, size = Infinity) {
  const e = plainly(problem)
  if (e.code !== "NO_SPACE" || e.elsewhere || size < FOUR_GB) return e
  const probe = path.join(dir, `.dotori-${crypto.randomBytes(6).toString("hex")}`)
  try {
    const { bavail, bsize } = await fsp.statfs(dir)
    if (bavail * bsize < FOUR_GB + 1e6) return e
    const file = await fsp.open(probe, "wx")
    const fits = await file.truncate(FOUR_GB).then(() => true, () => false)
    await file.close()
    return fits ? e : new EngineError("FILE_TOO_BIG", TOO_BIG)
  } catch {
    return e
  } finally {
    await fsp.rm(probe, { force: true }).catch(() => {})
  }
}

const PATIENT = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }

// A folder for files on their way, right where they will go. It is removed whatever happens, so nothing that exists only
// once may be put into it.
async function makeStage(dir) {
  // Unlike the rest of Node, mkdtemp does not take long paths as they are.
  const made = await fsp.mkdtemp(path.toNamespacedPath(path.join(dir, ".dotori-"))).catch((e) => {
    throw ["EPERM", "EACCES", "EROFS"].includes(e.code) ? new EngineError("ACCESS", "이 위치에 파일을 만들 권한이 없습니다. 다른 폴더에서 다시 해 주세요.") : e
  })
  return path.join(dir, path.basename(made))
}
// Whether a stage can be used in this folder. In some of them nothing may be listed, renamed or removed.
async function takesStage(dir) {
  const made = []
  try {
    const stage = await makeStage(dir)
    made.push(stage)
    await fsp.writeFile(path.join(stage, "0"), "")
    await fsp.readdir(stage)
    await fsp.rename(path.join(stage, "0"), `${stage}-`)
    made.push(`${stage}-`)
    await fsp.unlink(`${stage}-`)
    await fsp.rmdir(stage)
    return true
  } catch {
    for (const left of made) await fsp.rm(left, { recursive: true, force: true }).catch(() => {})
    return false
  }
}
async function withStage(dir, fn) {
  const stage = await makeStage(dir)
  try {
    return await fn(stage)
  } finally {
    await fsp.rm(stage, PATIENT)
  }
}

// Tries again for a moment, because a virus scanner may still be looking at a new file.
async function patiently(fn, tries = 10) {
  for (let left = tries; ; left--) {
    try {
      return await fn()
    } catch (e) {
      if (!left || !["EBUSY", "EPERM", "EACCES"].includes(e.code)) throw e
      await new Promise((done) => setTimeout(done, 100))
    }
  }
}

// Changes an archive. The engine writes the new one next to it as name.zip.tmp, then removes the old one and gives the new
// one its name. When that is stopped, an unfinished new one is cleared away, but never the only one there is.
const turns = new Map()
async function change(archive, fn) {
  // One change after the other, because two at once would each take the other's work for their own.
  const key = path.resolve(archive).toLowerCase()
  const turn = (turns.get(key) ?? Promise.resolve()).then(() => changeNow(archive, fn))
  const over = turn.catch(() => {})
  turns.set(key, over)
  try {
    return await turn
  } finally {
    if (turns.get(key) === over) turns.delete(key)
  }
}
async function changeNow(archive, fn) {
  const { dir, base } = path.parse(archive)
  // The engine puts a number in between when name.zip.tmp is taken.
  const isDraft = (n) => n.toLowerCase().startsWith(base.toLowerCase()) && /^(\.[0-9a-f]{4,8})?\.tmp\d*$/i.test(n.slice(base.length))
  const drafts = async () => (await fsp.readdir(dir).catch(() => [])).filter(isDraft)
  const others = new Set(await drafts())
  try {
    return await fn()
  } catch (e) {
    for (const name of await drafts()) {
      if (others.has(name)) continue
      const draft = path.join(dir, name)
      // Looked up again each time, since what is there decides whether the draft may go.
      await patiently(() => (fs.existsSync(archive) ? fsp.unlink(draft) : fsp.rename(draft, archive))).catch(() => {
        if (!fs.existsSync(archive) && fs.existsSync(draft))
          throw new EngineError("LEFT", `압축 파일의 이름을 되돌리지 못했습니다. 같은 폴더의 "${name}" 파일이 그 압축 파일이니, 이름을 "${base}"(으)로 바꿔 주세요.`)
      })
    }
    throw e
  }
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

// A copy never costs the file that was there. Windows would empty that one first and then find that the disk is full.
async function copyTo(src, dst, replace) {
  if (!replace) return fsp.copyFile(src, dst, fs.constants.COPYFILE_EXCL)
  const draft = path.join(path.dirname(dst), `.dotori-${crypto.randomBytes(6).toString("hex")}`)
  try {
    await fsp.copyFile(src, draft)
    await patiently(() => fsp.rename(draft, dst))
  } catch (e) {
    await fsp.rm(draft, { force: true }).catch(() => {})
    throw e
  }
}

// Copies or moves src to dst, merging folders and applying the overwrite rule to files.
// The rule is about files that both sides have. It is not meant for what this job has put there itself (written), nor for
// files whose name was only made up on the way (madeUp). Those get a free name, so none of them is lost or takes the place
// of something else. In place of a file that is there, one that must not be replaced (own) or a damaged one (broken) gets a
// free name too.
// stage: src was only unpacked to be moved here. A new folder is moved in one go (whole), and what cannot be put in its
// place does not keep the others from it, but is noted in problems.
async function transferInto(src, dst, rule) {
  const { overwrite, move, signal, join = false, written = new Set(), madeUp = () => false, stage } = rule
  if (signal?.aborted) throw new EngineError("CANCELLED", "작업을 취소했습니다.")
  const srcStat = await fsp.lstat(src)
  // A link to a folder that the user has there counts as that folder. One that came out of the archive does not.
  const dstStat = await (!stage || written.has(dst.toLowerCase()) ? fsp.lstat(dst) : fsp.stat(dst).catch(() => fsp.lstat(dst))).catch(() => null)
  if (srcStat.isDirectory()) {
    if (dstStat && !dstStat.isDirectory()) throw new EngineError("CONFLICT", `같은 이름의 파일이 있습니다: ${path.basename(dst)}`)
    if (stage?.whole && !dstStat && (await fsp.rename(src, dst).then(() => true, () => false))) return
    await fsp.mkdir(dst, { recursive: true })
    for (const name of await fsp.readdir(src)) {
      const to = path.join(dst, join ? joined(name) : name)
      await transferInto(path.join(src, name), to, { ...rule, written }).catch((e) => {
        if (!stage || ["CANCELLED", "ENOSPC", "NO_SPACE", "FILE_TOO_BIG"].includes(e.code)) throw e
        stage.problems.push({ name: path.basename(to), e })
      })
    }
    // Skipped files stay in the source, so only an empty folder is removed.
    if (move) await fsp.rmdir(src).catch(() => {})
    return
  }
  let replace = false
  if (dstStat) {
    const mine = written.has(dst.toLowerCase()) || madeUp(src)
    if (overwrite === "skip" && !mine) return
    if (overwrite === "rename" || mine || stage?.broken(src) || (await stage?.own(dst))) dst = await freeName(dst)
    else if (dstStat.isDirectory()) throw new EngineError("CONFLICT", `같은 이름의 폴더가 있습니다: ${path.basename(dst)}`)
    else {
      replace = true
      // Windows does not replace a file that is marked as read-only.
      if (!(dstStat.mode & 0o200)) await fsp.chmod(dst, 0o666)
    }
  }
  written.add(dst.toLowerCase())
  if (move) {
    try {
      // When several could not be moved, the reason is hardly a virus scanner that is about to let go.
      return await patiently(() => fsp.rename(src, dst), stage?.problems.length > 2 ? 0 : 10)
    } catch (e) {
      // What another program still reads can be copied.
      if (e.code !== "EXDEV" && (!stage || replace)) throw e
    }
  }
  await copyTo(src, dst, replace).catch(async (e) => {
    throw await orTooBig(e, path.dirname(dst), srcStat.size)
  })
  if (move) await fsp.rm(src).catch((e) => {
    if (!stage) throw e
  })
}

const archiveStem = (file) =>
  path.basename(file).replace(/\.\d{3}$/, "").replace(/(\.tar)?\.[^.]+$/i, "").replace(/[. ]+$/, "") || "압축 풀기"

// The parts of a path that say where it is. Some archives write "." or ".." in front, which the engine leaves out.
const steps = (p) => p.split("\\").filter((name) => name && name !== "." && name !== "..")

// Smart extraction: a single top-level item goes straight to dest, anything else gets its own folder.
const needsFolder = (entries) => new Set(entries.map((e) => steps(e.path)[0]).filter(Boolean)).size > 1

// Files that Windows would take for the same one. again: the names that are there several times. rounds: the names that
// differ from an earlier one only a little, for example in upper and lower case. Those of one round do not get in each
// other's way.
const diskKey = (p) => joined(steps(p).join("\\")).toLowerCase().replace(/[<>:"|?*]/g, "_")
function findDoubles(entries) {
  const names = new Map()
  const again = new Set()
  for (const e of entries) {
    if (e.folder) continue
    const key = diskKey(e.path)
    const known = names.get(key)
    if (known === undefined) names.set(key, e.path)
    else if (known === e.path || known.has?.(e.path)) again.add(key)
    else names.set(key, new Set(typeof known === "string" ? [known, e.path] : [...known, e.path]))
  }
  const rounds = []
  for (const same of names.values()) if (typeof same !== "string") [...same].slice(1).forEach((p, i) => (rounds[i] ??= []).push(p))
  // Whether the engine made this name up for a file that is there several times: a.txt, a_1.txt, a_2.txt.
  const madeUp = (p) => {
    if (!again.size || names.has(diskKey(p))) return false
    for (let m = p; (m = m.match(/^(.*)_\d+(\.[^.\\]*)?$/s)); ) if (again.has(diskKey((m = m[1] + (m[2] ?? ""))))) return true
    return false
  }
  return { again, rounds, madeUp }
}

// Where the folder being viewed ended up. The way down is followed on disk, because the engine changes names that Windows
// cannot have. So it never leads out of the folder that was just unpacked, whatever the archive says.
async function followDown(from, base) {
  for (const name of steps(base)) {
    const inside = await fsp.readdir(from, { withFileTypes: true })
    const next = inside.find((d) => d.name === name) ?? inside[0]
    if (!next?.isDirectory()) break
    from = path.join(from, next.name)
  }
  return from
}
async function ownFolder(archive, dest, overwrite) {
  const folder = path.join(dest, archiveStem(archive))
  return overwrite === "rename" && fs.existsSync(folder) ? freeName(folder) : folder
}

// Tries the password on one locked file first, because a wrong one would otherwise leave empty files behind.
async function checkPassword({ entries, solid }, archive, password, ctx) {
  const files = entries.filter((e) => e.encrypted && !e.folder && e.size > 0)
  // The first one is reached soonest in a solid archive, the smallest one is quickest in others.
  const locked = solid || !files.length ? files[0] : files.reduce((a, b) => (b.packed < a.packed ? b : a))
  if (locked) await withListFile([locked.path], (list) => run(["t", archive, "-y", "-spd", EXACT, ...nameArgs(archive), list], { password, signal: ctx.signal }))
}

// Said at the end about files that could not be put in their place.
function notPlaced(problems) {
  const [{ name, e }] = problems
  const more = problems.length > 1 ? ` 외 ${problems.length - 1}개` : ""
  if (e.code === "CONFLICT") return new EngineError("CONFLICT", `${e.message}${more}. 나머지는 모두 풀었습니다.`)
  return new EngineError("BUSY", `"${name}"${more} 파일을 바꾸지 못했습니다. 다른 프로그램에서 쓰고 있는지 확인해 주세요. 나머지는 모두 풀었습니다.`)
}

// items are paths inside the archive; base is the folder being viewed, which is stripped from the result.
// own always makes a folder named after the archive. Returns the folder the files ended up in.
async function extract({ archive, items = [], base = "", dest, overwrite = "rename", smart = false, own = false, keepOrigin = true, password }, ctx = {}) {
  if (!Object.hasOwn(OVERWRITE_FLAGS, overwrite)) throw new EngineError("BAD_REQUEST", "알 수 없는 덮어쓰기 방식입니다.")
  const info = await openArchive(archive, password)
  const { entries } = info
  if (!info.alzip) await checkPassword(info, archive, password, ctx)
  if (!items.length && (own || (smart && needsFolder(entries)))) dest = await ownFolder(archive, dest, overwrite)
  // The first folder that had to be made. Undefined when dest is there already.
  const fresh = await fsp.mkdir(dest, { recursive: true })
  const unpack = (target, flag, ...lists) =>
    run(["x", archive, `-o${target}`, "-y", flag, "-spd", EXACT, ...nameArgs(archive), ...(keepOrigin ? ["-snz"] : []), ...lists], { password, ...ctx }).catch((e) => {
      // The password was right for another file, so asking for it again would not help.
      throw e.code === "WRONG_PASSWORD" && e.finished ? Object.assign(new EngineError("DAMAGED", "일부 파일이 손상되었거나 암호가 다릅니다. 나머지는 풀었습니다."), { finished: true, broken: e.broken }) : e
    })
  const origin = info.alzip && keepOrigin ? await originOf(archive) : null
  const unpackAlzip = (target) => alzipJob("extract", { file: archive, type: info.type, items, dest: target, password, origin }, ctx)
  const unpackItems = (target, flag, ...lists) => (items.length ? withListFile(items, (list) => unpack(target, flag, list, ...lists)) : unpack(target, flag, ...lists))
  const join = entries.some((e) => e.path !== joined(e.path))
  // With "rename" the engine keeps them all by itself.
  const tar = info.type === "tar"
  const { again, rounds, madeUp } = info.alzip || (overwrite === "rename" && !tar) ? { again: new Set(), rounds: [] } : findDoubles(entries)
  const plain = !base && !join && !info.alzip && !again.size && !rounds.length
  const staged = async (stage) => {
    // A damaged file does not keep the others from being unpacked. It is told when they are in their place.
    let damage = null
    const broken = []
    const orGoOn = (job) =>
      job.catch((e) => {
        if (!e.finished) throw e
        damage ??= e
        broken.push(e.broken)
      })
    const folders = [path.join(stage, "0")]
    await fsp.mkdir(folders[0])
    // A TAR is updated by adding the newer file at its end, so the last one of the same name counts. Elsewhere all of them
    // are kept, under names that the engine makes up.
    const flag = tar ? OVERWRITE_FLAGS.overwrite : OVERWRITE_FLAGS.rename
    // Files that are skipped in the end need not be unpacked first. A very long list would take longer than that.
    const there = plain && overwrite === "skip" ? entries.filter((e) => !e.folder && fs.existsSync(path.join(dest, ...steps(e.path)))) : []
    const skipped = (there.length < 20000 ? there : there.filter((e) => e.size > 1e6)).map((e) => e.path)
    if (info.alzip) await unpackAlzip(folders[0])
    else if (skipped.length) await orGoOn(withListFile(skipped, (list) => unpackItems(folders[0], flag, `-x${list}`)))
    else if (!rounds.length) await orGoOn(unpackItems(folders[0], flag))
    else {
      await orGoOn(withListFile(rounds.flat(), (list) => unpackItems(folders[0], flag, `-x${list}`)))
      const wanted = (p) => (!base || p.startsWith(`${base}\\`)) && (!items.length || items.some((i) => p === i || p.startsWith(`${i}\\`)))
      for (const names of rounds.map((r) => r.filter(wanted))) {
        if (!names.length) continue
        const folder = path.join(stage, String(folders.length))
        await fsp.mkdir(folder)
        await orGoOn(withListFile(names, (list) => unpack(folder, flag, list)))
        folders.push(folder)
      }
    }
    const inPath = (folder) => (file) => path.relative(folder, file)
    // Without names, any of the files may be a damaged one.
    const hurt = damage && broken.every((names) => names.length) ? new Set(broken.flat().map(diskKey)) : null
    const sources = (await partsOf(archive)).map((file) => path.resolve(file))
    const problems = []
    const written = new Set()
    for (const folder of folders) {
      const inside = inPath(folder)
      const rule = {
        overwrite, move: true, signal: ctx.signal, join, written,
        madeUp: (file) => !tar && !info.alzip && madeUp?.(inside(file)),
        stage: {
          problems,
          whole: !join && folders.length === 1,
          broken: (file) => Boolean(damage) && (!hurt || hurt.has(diskKey(inside(file)))),
          // The archive must not be replaced by a file that came out of it.
          own: (file) => isSameFile(file, sources),
        },
      }
      await transferInto(await followDown(folder, base), dest, rule)
    }
    if (problems.length) throw Object.assign(notPlaced(problems), { finished: true })
    if (damage) throw damage
  }
  try {
    // In a folder that was just made nothing can be replaced, and it can be thrown away as a whole, so the files go right
    // there. Elsewhere they are unpacked next to it and moved at the end, so that a full disk or a stop never leaves a file
    // that is cut off, nor costs the file it was to replace. Links would then lead to the wrong place.
    if (plain && (fresh || info.links || !(await takesStage(dest)))) await unpackItems(dest, OVERWRITE_FLAGS[overwrite])
    else await withStage(dest, staged)
  } catch (e) {
    if (fresh && !e.finished) await fsp.rm(fresh, PATIENT).catch(() => {})
    throw await orTooBig(e, fresh ? path.dirname(path.resolve(fresh)) : dest, entries.reduce((most, { size }) => Math.max(most, size), 0))
  }
  return dest
}

// The bytes of one file, without writing it to disk.
async function readItem({ archive, item, password, limit }, ctx = {}) {
  const alz = await alzip.typeOf(archive)
  if (alz) return Buffer.from(await alzipJob("read", { file: archive, type: alz, item, password, limit }, ctx))
  return withListFile([item], (list) => run(["x", archive, "-so", "-y", "-spd", EXACT, ...nameArgs(archive), list], { password, raw: true, limit, signal: ctx.signal }))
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

// The files of an archive that adding these would replace, and whether their names are the same to the letter.
async function takenNames({ archive, files, password, cwd = "" }) {
  const byName = new Map()
  for (const e of (await openArchive(archive, password)).entries) if (!e.folder) byName.set(e.path.toLowerCase(), [...(byName.get(e.path.toLowerCase()) ?? []), e.path])
  const taken = []
  let exact = true
  const look = async (file, name) => {
    // What cannot be read is left for the engine to report.
    const stat = await fsp.stat(file).catch(() => null)
    if (stat?.isDirectory()) {
      for (const n of await fsp.readdir(file).catch(() => [])) await look(path.join(file, n), path.join(name, n))
      return
    }
    const same = byName.get(name.toLowerCase())
    if (!same) return
    // The engine would take the old one out and then find that it cannot put the new one in.
    await fsp.open(file).then((f) => f.close(), () => {
      throw new EngineError("BUSY", `"${path.basename(file)}" 파일을 읽지 못해 압축 파일을 그대로 두었습니다. 다른 프로그램에서 쓰고 있는지 확인해 주세요.`)
    })
    taken.push(same.find((n) => n === name) ?? same[0])
    exact &&= same.includes(name)
  }
  for (const file of files) await look(path.resolve(cwd, file), cwd ? file : path.basename(file))
  return { taken, exact }
}

// The engine goes on when it cannot read a file, and names it at the end.
function missedFiles(output) {
  const lists = [...output.matchAll(/WARNINGS for files[^\n]*:\r?\n\s*\n([\s\S]*?)\n-{8,}/g)].map((m) => m[1])
  return [...new Set(lists.join("\n").split(/\r?\n/).map((l) => l.match(/^(.+) : /)?.[1]).filter(Boolean))]
}

// Returns the path of the first file it made. unique gives a new archive another name when its name is taken.
// Files with the same name in an existing archive are only replaced with replace.
async function add({ archive, files, format, level = 5, password, encryptNames = false, volume, sfx = false, create = false, unique = false, replace = false, cwd }, ctx = {}) {
  const { dir, name, ext } = path.parse(archive)
  // Every file that belongs to a new archive of this name. In parts it is name.zip.001 and so on, and a self-extracting one
  // is name.exe with name.7z.001 and so on.
  const present = async (file) => {
    const { name, base } = path.parse(file)
    const [whole, parts] = [base.toLowerCase(), `${sfx ? `${name}.7z` : base}.`.toLowerCase()]
    if (fs.existsSync(file)) return true
    const names = await fsp.readdir(dir).catch(() => [])
    return names.some((n) => n.toLowerCase() === whole || (n.toLowerCase().startsWith(parts) && /^\d{3,}$/.test(n.slice(parts.length))))
  }
  const free = async () => {
    let file = archive
    for (let n = 1; await present(file); n++) file = path.join(dir, `${name}_${n}${ext}`)
    return file
  }
  if (unique) archive = await free()
  if (create && (await present(archive))) throw new EngineError("EXISTS", "같은 이름의 압축 파일이 이미 있습니다.")
  if (!files?.length) throw new EngineError("BAD_REQUEST", "추가할 파일이 없습니다.")
  const info = await engineInfo()
  const spec = info?.formats.find((f) => f.name === format && f.create)
  if (!spec) throw new EngineError("UNSUPPORTED", "이 형식으로는 압축할 수 없습니다.")
  if (!cwd && files.some((f) => isInside(f, archive))) throw new EngineError("CONFLICT", "압축 파일을 자기 자신 안에 넣을 수 없습니다.")
  if (password && format !== "zip" && format !== "7z") throw new EngineError("UNSUPPORTED", "이 형식은 암호를 지원하지 않습니다.")
  // Programs do not agree on how other letters are turned into a ZIP password, so 7-Zip refuses them.
  if (password && format === "zip" && /[^\x20-\x7e]/.test(password)) throw new EngineError("BAD_PASSWORD", "ZIP 암호에는 영문, 숫자, 기호만 쓸 수 있습니다. 한글 암호를 쓰려면 7Z 형식을 골라 주세요.")
  if (volume && !/^\d+[kmg]$/.test(volume)) throw new EngineError("BAD_REQUEST", "분할 크기가 올바르지 않습니다.")
  // What is left out because it cannot be read is told when everything else is done.
  let partly = null
  const pack = async (target, type, list, ...extra) => {
    const args = [target, ...extra, `-t${type}`, "-spd", "-y"]
    if (type !== "tar" && type !== "wim") args.push(`-mx=${Math.min(MAX_LEVEL, Math.max(0, Number(level) || 0))}`)
    if (type === format) {
      if (password) args.push("-p", ...(format === "zip" ? ["-mem=AES256"] : encryptNames ? ["-mhe=on"] : []))
      if (volume) args.push(`-v${volume}`)
      if (sfx && format === "7z" && info.sfx) args.push("-sfx7z.sfx")
    }
    await withListFile(list, (file) => run(["a", ...args, file], { password, passwordTwice: true, cwd, ...ctx })).catch((e) => {
      const missed = e.exit === 1 ? missedFiles(e.output) : []
      if (!missed.length) throw e
      const some = !/^Files read from disk: 0\r?$/m.test(e.output)
      const what = `"${path.basename(missed[0])}"${missed.length > 1 ? ` 외 ${missed.length - 1}개` : ""}`
      partly = new EngineError("PARTLY", `${what} 파일을 읽지 못해 ${some ? "빼고 압축했습니다" : "압축하지 못했습니다"}. 다른 프로그램에서 쓰고 있는지 확인해 주세요.`)
      if (!some) throw partly
    })
  }
  if (!create && fs.existsSync(archive)) {
    const { taken, exact } = await takenNames({ archive, files, password, cwd })
    if (taken.length && !replace) throw new EngineError("TAKEN", taken.length > 1 ? `"${taken[0]}" 외 ${taken.length - 1}개` : `"${taken[0]}"`)
    await change(archive, () => pack(archive, format, files, ...(exact ? [EXACT] : []))).catch(async (e) => {
      throw await orTooBig(e, dir)
    })
    if (partly) throw partly
    return archive
  }
  // Written under a name that nobody else uses, so that clearing up can never meet a file of someone else.
  const draft = `.dotori-${crypto.randomBytes(6).toString("hex")}`
  // Only parts have to be looked for. Some folders cannot be listed.
  const mine = async () => (volume ? (await fsp.readdir(dir)).filter((n) => n.startsWith(draft)).sort() : [`${draft}${ext}`])
  const named = []
  try {
    const target = path.join(dir, `${draft}${ext}`)
    // gzip, xz and similar hold one file, so several files or a folder are packed into a tar first.
    if (!spec.single || (files.length === 1 && (await fsp.stat(files[0])).isFile())) await pack(target, format, files)
    else
      await withStage(os.tmpdir(), async (stage) => {
        const tar = path.join(stage, `${archiveStem(archive)}.tar`)
        await pack(tar, "tar", files).catch((e) => {
          throw Object.assign(e, { elsewhere: true })
        })
        await pack(target, format, [tar])
      })
    // Someone else may have taken the name in the meantime.
    archive = await free()
    for (const n of await mine()) {
      const to = path.join(dir, path.parse(archive).name + n.slice(draft.length))
      await patiently(() => fsp.rename(path.join(dir, n), to)).catch((e) => {
        // Complete, only the name could not be given. That is no reason to throw the work away.
        throw named.length ? e : new EngineError("LEFT", `압축은 끝났지만 이름을 붙이지 못했습니다. 같은 폴더의 "${n}" 파일이 만들어진 압축 파일입니다.`)
      })
      named.push(to)
    }
  } catch (e) {
    if (e.code === "LEFT") throw e
    for (const file of [...named, ...(await mine().catch(() => [])).map((n) => path.join(dir, n))]) await patiently(() => fsp.unlink(file)).catch(() => {})
    throw await orTooBig(e, dir)
  }
  if (partly) throw partly
  return named.includes(archive) ? archive : named[0]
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
    await add({ archive, files: [item], format, password, cwd: stage, replace: true }, ctx)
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
    await change(archive, () => run(["rn", "-spd", EXACT, "--", archive, item, target], { password, ...ctx }))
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
  await withListFile(items, (list) => change(archive, () => run(["d", archive, "-spd", "-y", EXACT, list], { password, ...ctx })))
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
  return withStage(dir, async (stage) => {
    const copy = path.join(stage, "repaired.zip")
    const { files, lost, complete } = await rebuildZip(archive, copy, ctx).catch((e) => {
      throw ctx.signal?.aborted ? new EngineError("CANCELLED", "작업을 취소했습니다.") : e
    })
    let saved = files.filter((f) => !f.folder).length
    if (!saved) throw new EngineError("DAMAGED", "살릴 수 있는 파일을 찾지 못했습니다.")
    // Rarer ways of packing are checked by the engine, one file at a time.
    const doubtful = files.some((f) => !f.checked && !f.locked) ? (await openArchive(copy)).entries.filter((_, i) => !files[i].checked && !files[i].locked) : []
    for (const { path: item } of doubtful) {
      try {
        await withListFile([item], (list) => run(["t", copy, "-y", "-spd", EXACT, list], { signal: ctx.signal }))
      } catch (e) {
        if (e.code === "CANCELLED") throw e
        await remove({ archive: copy, items: [item] }, ctx)
        lost.push(item)
        saved--
      }
    }
    if (!saved) throw new EngineError("DAMAGED", "살릴 수 있는 파일을 찾지 못했습니다.")
    const origin = await originOf(archive)
    // Some USB drives cannot hold it.
    if (origin) await fsp.writeFile(`${copy}:Zone.Identifier`, origin).catch(() => {})
    let target = path.join(dir, `${name} (복구됨).zip`)
    if (fs.existsSync(target)) target = await freeName(target)
    await fsp.rename(copy, target)
    return { archive: target, saved, lost, locked: files.filter((f) => f.locked).length, complete }
  })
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

const knownDrives = () =>
  new Promise((done) => execFile("fsutil", ["fsinfo", "drives"], { windowsHide: true, timeout: 3000 }, (e, out) => done(String(out ?? "").match(/\b[A-Z]:\\/g) ?? [])))

async function listDir(dir) {
  if (!dir) {
    const letters = [..."CDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`)
    // A network drive out of reach takes half a minute to answer, a disk that was asleep some seconds, and the other letters
    // may have to wait for them. Then Windows is asked which letters it has given out, without touching the drives.
    const late = Symbol("late")
    const soon = (d) => Promise.race([fsp.access(d).then(() => d, () => null), new Promise((done) => setTimeout(done, 1500, late).unref())])
    let found = await Promise.all(letters.map(soon))
    if (found.includes(late)) {
      const given = await knownDrives()
      found = found.map((d, i) => (d === late ? given.includes(letters[i]) && letters[i] : d))
    }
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

const jobs = Object.fromEntries(Object.entries({ openArchive, readItem, extract, add, replaceItem, remove, test, repair, hash, rename, transferFiles }).map(([name, job]) => [name, clear(job)]))
module.exports = { EngineError, plainly, joined, locateEngine, engineInfo, partsOf, isPart, firstPart, setCodepage, ...jobs, matchPassword, makeFolder, listDir, isInside }

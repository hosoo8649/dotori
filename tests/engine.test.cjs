const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const engine = require("../electron/engine.cjs")
const oldZip = require("./old-zip.cjs")

let root
const at = (...p) => path.join(root, ...p)
const read = (...p) => fs.readFileSync(at(...p), "utf8")
const code = (c) => (e) => e.code === c

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "dotori-test-"))
  fs.mkdirSync(at("src", "새 폴더", "하위"), { recursive: true })
  fs.writeFileSync(at("src", "root.txt"), "root")
  fs.writeFileSync(at("src", "새 폴더", "안녕.txt"), "안녕하세요")
  fs.writeFileSync(at("src", "새 폴더", "하위", "[a] b.txt"), "deep")
})
after(() => fs.rmSync(root, { recursive: true, force: true }))

const sources = () => [at("src", "root.txt"), at("src", "새 폴더")]
const make = async (name, extra = {}) => {
  await engine.add({ archive: at(name), files: sources(), format: path.extname(name).slice(1), ...extra })
  return at(name)
}

for (const ext of ["zip", "7z", "tar"]) {
  test(`${ext}: create, list and extract everything`, async () => {
    const archive = await make(`basic.${ext}`)
    const info = await engine.openArchive(archive)
    assert.equal(info.type, ext)
    assert.equal(info.writable, true)
    const paths = info.entries.map((e) => e.path).sort()
    assert.deepEqual(paths, ["root.txt", "새 폴더", "새 폴더\\안녕.txt", "새 폴더\\하위", "새 폴더\\하위\\[a] b.txt"].sort())
    assert.equal(info.entries.find((e) => e.path === "새 폴더").folder, true)
    await engine.extract({ archive, dest: at(`out-${ext}`) })
    assert.equal(read(`out-${ext}`, "새 폴더", "안녕.txt"), "안녕하세요")
  })
}

test("Korean passwords: work for 7z, and are refused with a reason for zip", async () => {
  const archive = await make("korean.7z", { password: "비밀 번호", encryptNames: true })
  await engine.test({ archive, password: "비밀 번호" })
  execFileSync(engine.locateEngine(), ["t", archive, "-p비밀 번호"])
  await assert.rejects(make("korean.zip", { password: "비밀 번호" }), code("BAD_PASSWORD"))
  assert.ok(!fs.existsSync(at("korean.zip")))
})

test("extracting a selection drops the viewed folder from the path", async () => {
  const archive = await make("base.zip")
  await engine.extract({ archive, items: ["새 폴더\\하위"], base: "새 폴더", dest: at("out-base") })
  assert.deepEqual(fs.readdirSync(at("out-base")), ["하위"])
  assert.equal(read("out-base", "하위", "[a] b.txt"), "deep")
})

test("a name with brackets selects only that file", async () => {
  const archive = await make("wild.zip")
  await engine.extract({ archive, items: ["새 폴더\\하위\\[a] b.txt"], base: "새 폴더\\하위", dest: at("out-wild") })
  assert.deepEqual(fs.readdirSync(at("out-wild")), ["[a] b.txt"])
})

test("skip, rename and overwrite treat existing files correctly", async () => {
  const archive = await make("conflict.zip")
  for (const [items, base, file] of [[["root.txt"], "", "root.txt"], [["새 폴더\\안녕.txt"], "새 폴더", "안녕.txt"]]) {
    const dir = `out-conflict-${base ? "sub" : "root"}`
    const fresh = base ? "안녕하세요" : "root"
    fs.mkdirSync(at(dir))
    fs.writeFileSync(at(dir, file), "mine")
    await engine.extract({ archive, items, base, dest: at(dir), overwrite: "skip" })
    assert.equal(read(dir, file), "mine")
    assert.equal(fs.readdirSync(at(dir)).length, 1)
    await engine.extract({ archive, items, base, dest: at(dir), overwrite: "rename" })
    assert.equal(read(dir, file), "mine")
    assert.equal(fs.readdirSync(at(dir)).length, 2)
    await engine.extract({ archive, items, base, dest: at(dir), overwrite: "overwrite" })
    assert.equal(read(dir, file), fresh)
  }
})

test("passwords: required, wrong, right, and hidden names", async () => {
  const zip = await make("locked.zip", { password: "pw 1!" })
  const info = await engine.openArchive(zip)
  assert.ok(info.entries.filter((e) => !e.folder).every((e) => e.encrypted))
  await assert.rejects(engine.extract({ archive: zip, dest: at("out-l1") }), code("PASSWORD_REQUIRED"))
  await assert.rejects(engine.test({ archive: zip, password: "nope" }), code("WRONG_PASSWORD"))
  await engine.extract({ archive: zip, dest: at("out-l2"), password: "pw 1!" })
  assert.equal(read("out-l2", "root.txt"), "root")
  const sealed = await make("sealed.7z", { password: "pw", encryptNames: true })
  await assert.rejects(engine.openArchive(sealed), code("PASSWORD_REQUIRED"))
  await assert.rejects(engine.openArchive(sealed, "bad"), code("WRONG_PASSWORD"))
  assert.equal((await engine.openArchive(sealed, "pw")).entries.length, 5)
})

test("a Korean password works with archives made by 7-Zip itself", async () => {
  execFileSync(engine.locateEngine(), ["a", at("ko.7z"), at("src", "root.txt"), "-p비밀번호", "-mhe=on"], { stdio: "ignore" })
  assert.equal((await engine.openArchive(at("ko.7z"), "비밀번호")).entries[0].path, "root.txt")
})

test("delete removes a folder and keeps the rest", async () => {
  const archive = await make("del.zip")
  await engine.remove({ archive, items: ["새 폴더\\하위"] })
  const left = (await engine.openArchive(archive)).entries.map((e) => e.path)
  assert.deepEqual(left.sort(), ["root.txt", "새 폴더", "새 폴더\\안녕.txt"].sort())
})

test("bad input is reported clearly", async () => {
  fs.writeFileSync(at("fake.zip"), "not an archive")
  await assert.rejects(engine.openArchive(at("fake.zip")), code("NOT_ARCHIVE"))
  await assert.rejects(engine.openArchive(at("missing.zip")), code("NOT_FOUND"))
  await assert.rejects(engine.add({ archive: at("src", "x.zip"), files: [at("src")], format: "zip" }), code("CONFLICT"))
})

test("cancelling stops the job", async () => {
  const ctl = new AbortController()
  ctl.abort()
  await assert.rejects(engine.test({ archive: await make("c.zip") }, { signal: ctl.signal }), code("CANCELLED"))
})

test("copying and moving files", async () => {
  fs.mkdirSync(at("fm", "a", "sub"), { recursive: true })
  fs.writeFileSync(at("fm", "a", "sub", "f.txt"), "f")
  await engine.transferFiles({ files: [at("fm", "a")], dest: at("fm", "b") })
  assert.equal(read("fm", "b", "a", "sub", "f.txt"), "f")
  await engine.transferFiles({ files: [at("fm", "a")], dest: at("fm") })
  assert.equal(read("fm", "a_1", "sub", "f.txt"), "f")
  await engine.transferFiles({ files: [at("fm", "a")], dest: at("fm"), move: true })
  assert.equal(read("fm", "a", "sub", "f.txt"), "f")
  await assert.rejects(engine.transferFiles({ files: [at("fm", "a")], dest: at("fm", "a", "sub"), move: true }), code("CONFLICT"))
  await engine.transferFiles({ files: [at("fm", "a")], dest: at("fm", "c"), move: true })
  assert.equal(fs.existsSync(at("fm", "a")), false)
  assert.equal(read("fm", "c", "a", "sub", "f.txt"), "f")
})

test("the engine reports its formats and hashes", async () => {
  const info = await engine.engineInfo()
  const creatable = info.formats.filter((f) => f.create).map((f) => f.name)
  for (const f of ["zip", "7z", "tar", "gzip", "xz"]) assert.ok(creatable.includes(f), `${f} in ${creatable}`)
  assert.equal(info.formats.find((f) => f.name === "gzip").single, true)
  assert.equal(info.formats.find((f) => f.name === "zip").single, false)
  assert.equal(info.formats.find((f) => f.name === "iso").create, false)
  assert.ok(info.hashers.includes("SHA256"))
  assert.match(info.version, /^\d+\.\d+/)
})

test("smart extraction makes a folder only when it is needed", async () => {
  const many = await make("여러 개.zip")
  assert.equal(await engine.extract({ archive: many, dest: at("smart"), smart: true }), at("smart", "여러 개"))
  assert.equal(await engine.extract({ archive: many, dest: at("smart"), smart: true }), at("smart", "여러 개_1"))
  await engine.add({ archive: at("one.zip"), files: [at("src", "새 폴더")], format: "zip" })
  assert.equal(await engine.extract({ archive: at("one.zip"), dest: at("smart1"), smart: true }), at("smart1"))
  assert.deepEqual(fs.readdirSync(at("smart1")), ["새 폴더"])
})

test("files from a downloaded archive keep the download mark", async () => {
  const archive = await make("web.zip")
  fs.writeFileSync(`${archive}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n")
  await engine.extract({ archive, dest: at("motw") })
  assert.match(fs.readFileSync(`${at("motw", "root.txt")}:Zone.Identifier`, "utf8"), /ZoneId=3/)
  await engine.extract({ archive, items: ["새 폴더\\안녕.txt"], base: "새 폴더", dest: at("motw-sub") })
  assert.match(fs.readFileSync(`${at("motw-sub", "안녕.txt")}:Zone.Identifier`, "utf8"), /ZoneId=3/)
  await engine.extract({ archive, dest: at("motw-off"), keepOrigin: false })
  assert.throws(() => fs.readFileSync(`${at("motw-off", "root.txt")}:Zone.Identifier`))
})

test("tar.gz is built for a folder and plain gz for one file", async () => {
  await engine.add({ archive: at("dir.tar.gz"), files: sources(), format: "gzip" })
  const outer = await engine.openArchive(at("dir.tar.gz"))
  assert.equal(outer.entries.length, 1)
  assert.equal(outer.entries[0].path, "dir.tar")
  await engine.extract({ archive: at("dir.tar.gz"), dest: at("tgz") })
  assert.equal((await engine.openArchive(at("tgz", "dir.tar"))).entries.length, 5)
  await engine.add({ archive: at("root.txt.gz"), files: [at("src", "root.txt")], format: "gzip" })
  assert.equal((await engine.openArchive(at("root.txt.gz"))).entries[0].path, "root.txt")
})

test("split volumes and self-extracting archives", async () => {
  fs.writeFileSync(at("big.bin"), require("node:crypto").randomBytes(250 * 1024))
  await engine.add({ archive: at("vol.7z"), files: [at("big.bin")], format: "7z", volume: "100k" })
  assert.ok(fs.existsSync(at("vol.7z.003")))
  await engine.extract({ archive: at("vol.7z.001"), dest: at("vol-out") })
  assert.deepEqual(fs.readFileSync(at("vol-out", "big.bin")), fs.readFileSync(at("big.bin")))
  await engine.add({ archive: at("self.exe"), files: sources(), format: "7z", sfx: true })
  assert.equal(fs.readFileSync(at("self.exe")).subarray(0, 2).toString(), "MZ")
  assert.ok((await engine.openArchive(at("self.exe"))).entries.some((e) => e.path === "root.txt"))
})

test("hashes match Node's own result", async () => {
  const files = [at("src", "root.txt"), at("src", "새 폴더", "안녕.txt")]
  const rows = await engine.hash({ files })
  assert.equal(rows.length, 2)
  const sha = (f) => require("node:crypto").createHash("sha256").update(fs.readFileSync(f)).digest("hex")
  assert.deepEqual(rows.map((r) => r.values.SHA256).sort(), files.map(sha).sort())
  assert.ok(rows.some((r) => r.name.endsWith("안녕.txt")))
})

test("renaming inside an archive and on disk", async () => {
  const archive = await make("rn.zip")
  await engine.rename({ archive, item: "새 폴더", name: "바뀐 폴더" })
  const paths = (await engine.openArchive(archive)).entries.map((e) => e.path).sort()
  assert.deepEqual(paths, ["root.txt", "바뀐 폴더", "바뀐 폴더\\안녕.txt", "바뀐 폴더\\하위", "바뀐 폴더\\하위\\[a] b.txt"].sort())
  await assert.rejects(engine.rename({ archive, item: "root.txt", name: "바뀐 폴더" }), code("CONFLICT"))
  await assert.rejects(engine.rename({ archive, item: "root.txt", name: "..\\x" }), code("BAD_NAME"))
  await engine.makeFolder({ dir: root, name: "made" })
  await assert.rejects(engine.makeFolder({ dir: root, name: "made" }), code("CONFLICT"))
  await engine.rename({ item: at("made"), name: "made2" })
  assert.ok(fs.existsSync(at("made2")))
})

test("a wrong or missing password leaves nothing behind", async () => {
  const archive = await make("clean.zip", { password: "pw" })
  await assert.rejects(engine.extract({ archive, dest: at("clean"), password: "bad" }), code("WRONG_PASSWORD"))
  await assert.rejects(engine.extract({ archive, dest: at("clean") }), code("PASSWORD_REQUIRED"))
  assert.equal(fs.existsSync(at("clean")), false)
})

test("creating an archive never adds to an existing file", async () => {
  const archive = await make("exists.zip")
  await assert.rejects(engine.add({ archive, files: sources(), format: "zip", create: true }), code("EXISTS"))
})

test("progress is reported and never mixes with results", async () => {
  const seen = []
  const ctx = { onProgress: (p) => seen.push(p) }
  fs.writeFileSync(at("100% 완료.bin"), require("node:crypto").randomBytes(24 * 1024 * 1024))
  const [row] = await engine.hash({ files: [at("100% 완료.bin")] }, ctx)
  assert.equal(row.values.SHA256, require("node:crypto").createHash("sha256").update(fs.readFileSync(at("100% 완료.bin"))).digest("hex"))
  await engine.add({ archive: at("progress.7z"), files: [at("100% 완료.bin")], format: "7z" }, ctx)
  assert.ok(seen.length > 1 && seen.every((p) => p >= 0 && p <= 100), String(seen))
  assert.deepEqual(seen.filter((p) => p === 100).length <= 3, true, String(seen))
})

test("a kept listing is never stale and never skips the password", async () => {
  const archive = await make("kept.zip")
  const before = await engine.openArchive(archive)
  assert.equal(await engine.openArchive(archive), before)
  await engine.remove({ archive, items: ["root.txt"] })
  assert.ok(!(await engine.openArchive(archive)).entries.some((e) => e.path === "root.txt"))
  const locked = await make("kept.7z", { password: "pw", encryptNames: true })
  await engine.openArchive(locked, "pw")
  await assert.rejects(engine.openArchive(locked), code("PASSWORD_REQUIRED"))
  await engine.openArchive(locked, "pw")
  await assert.rejects(engine.openArchive(locked, "nope"), code("WRONG_PASSWORD"))
})

test("a changed file goes back to its place and hidden names stay hidden", async () => {
  fs.writeFileSync(at("changed.txt"), "고친 내용")
  for (const [name, extra] of [["back.zip", {}], ["back.7z", { password: "pw", encryptNames: true }]]) {
    const archive = await make(name, extra)
    const before = (await engine.openArchive(archive, extra.password)).entries.map((e) => e.path).sort()
    await engine.replaceItem({ archive, item: "새 폴더\\하위\\[a] b.txt", file: at("changed.txt"), format: path.extname(name).slice(1), password: extra.password })
    assert.deepEqual((await engine.openArchive(archive, extra.password)).entries.map((e) => e.path).sort(), before)
    await engine.extract({ archive, dest: at(`out-${name}`), password: extra.password })
    assert.equal(read(`out-${name}`, "새 폴더", "하위", "[a] b.txt"), "고친 내용")
    assert.equal(read(`out-${name}`, "root.txt"), "root")
  }
  await assert.rejects(engine.openArchive(at("back.7z")), code("PASSWORD_REQUIRED"))
  await assert.rejects(engine.replaceItem({ archive: at("gone.zip"), item: "a.txt", file: at("changed.txt"), format: "zip" }), code("NOT_FOUND"))
  assert.equal(fs.existsSync(at("gone.zip")), false)
  await assert.rejects(engine.replaceItem({ archive: at("back.zip"), item: "..\\..\\x.txt", file: at("changed.txt"), format: "zip" }), code("BAD_NAME"))
})

test("one file can be read without extracting, up to a limit", async () => {
  const archive = await make("peek.zip", { password: "pw" })
  const item = "새 폴더\\안녕.txt"
  assert.equal((await engine.readItem({ archive, item, password: "pw", limit: 1000 })).toString(), "안녕하세요")
  await assert.rejects(engine.readItem({ archive, item, password: "pw", limit: 3 }), code("TOO_BIG"))
  await assert.rejects(engine.readItem({ archive, item, limit: 1000 }), code("PASSWORD_REQUIRED"))
  await assert.rejects(engine.readItem({ archive, item, password: "no", limit: 1000 }), code("WRONG_PASSWORD"))
})

test("split-up Hangul from a Mac is joined when extracting", async () => {
  const mac = (s) => s.normalize("NFD")
  fs.mkdirSync(at("mac", mac("한글 폴더")), { recursive: true })
  fs.writeFileSync(at("mac", mac("한글 폴더"), mac("보고서.txt")), "m")
  await engine.add({ archive: at("mac.zip"), files: [at("mac", mac("한글 폴더"))], format: "zip" })
  const { entries } = await engine.openArchive(at("mac.zip"))
  assert.ok(entries.some((e) => e.path === mac("한글 폴더\\보고서.txt")))
  await engine.extract({ archive: at("mac.zip"), dest: at("mac-all") })
  assert.deepEqual(fs.readdirSync(at("mac-all")), ["한글 폴더"])
  assert.deepEqual(fs.readdirSync(at("mac-all", "한글 폴더")), ["보고서.txt"])
  await engine.extract({ archive: at("mac.zip"), items: [mac("한글 폴더\\보고서.txt")], base: mac("한글 폴더"), dest: at("mac-one") })
  assert.deepEqual(fs.readdirSync(at("mac-one")), ["보고서.txt"])
})

test("names of an old Japanese archive can be repaired", async () => {
  const file = at("japan.zip")
  fs.writeFileSync(file, oldZip([[oldZip.JAPANESE, "jp"]]))
  assert.notEqual((await engine.openArchive(file)).entries[0].path, "日本.txt")
  engine.setCodepage({ file, codepage: "932" })
  const info = await engine.openArchive(file)
  assert.equal(info.entries[0].path, "日本.txt")
  assert.equal(info.writable, false)
  await engine.extract({ archive: file, items: ["日本.txt"], dest: at("japan") })
  assert.equal(read("japan", "日本.txt"), "jp")
  engine.setCodepage({ file, codepage: null })
  assert.equal((await engine.openArchive(file)).writable, true)
  assert.throws(() => engine.setCodepage({ file, codepage: "1 -o" }), code("BAD_REQUEST"))
})

test("extracting to an own folder always makes one", async () => {
  await engine.add({ archive: at("하나.zip"), files: [at("src", "root.txt")], format: "zip" })
  assert.equal(await engine.extract({ archive: at("하나.zip"), dest: at("own"), own: true }), at("own", "하나"))
  assert.equal(await engine.extract({ archive: at("하나.zip"), dest: at("own"), own: true }), at("own", "하나_1"))
  assert.equal(read("own", "하나", "root.txt"), "root")
})

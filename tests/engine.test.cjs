const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const processes = require("node:child_process")
const { execFileSync, spawn } = processes
// The last engine that was started, for a test that ends it from outside.
let lastEngine
processes.spawn = (...args) => (lastEngine = spawn(...args))
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const engine = require("../electron/engine.cjs")
const oldZip = require("./old-zip.cjs")

// The files of the tests can be put on another drive. Not every drive knows rights, marks of downloads and links.
const TMP = process.env.DOTORI_TEST_DIR || os.tmpdir()
const can = (job) => {
  const dir = fs.mkdtempSync(path.join(TMP, "dotori-can-"))
  try {
    job(dir)
    return true
  } catch {
    return false
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const noNtfs = !can((dir) => fs.writeFileSync(path.join(dir, "a:b"), "")) && "not an NTFS drive"
const noLinks = !can((dir) => (fs.symlinkSync(dir, path.join(dir, "link"), "junction"), fs.readdirSync(path.join(dir, "link")))) && "no links to folders here"

let root
const at = (...p) => path.join(root, ...p)
const read = (...p) => fs.readFileSync(at(...p), "utf8")
const code = (c) => (e) => e.code === c

before(() => {
  root = fs.mkdtempSync(path.join(TMP, "dotori-test-"))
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

test("files from a downloaded archive keep the download mark", { skip: noNtfs }, async () => {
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

const tree = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort()
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  return file
}
const paths = async (archive) => (await engine.openArchive(archive)).entries.map((e) => e.path)

test("an archive whose names lead out of the folder never touches what is there", async () => {
  // Three folders up from the target, all with something of the user's in them.
  const dir = at("밖", "문서", "받은 파일")
  put(at("밖", "내 것.txt"), "mine")
  put(at("밖", "문서", "내 것.txt"), "mine")
  put(at("밖", "문서", "사진", "내 것.txt"), "mine")
  const archive = put(at("out-of.zip"), oldZip([["../a.txt", "a"], ["../../b.txt", "b"], ["../../사진/c.txt", "c"], ["ok/d.txt", "d"]]))
  const before = tree(at("밖")).filter((f) => f.endsWith("내 것.txt"))
  const cases = [["..\\a.txt", ".."], ["..\\..\\b.txt", "..\\.."], ["..\\..\\사진\\c.txt", "..\\..\\사진"]]
  for (const overwrite of ["rename", "overwrite", "skip"]) {
    for (const [item, base] of cases) {
      await engine.extract({ archive, items: [item], base, dest: dir, overwrite })
      assert.deepEqual(tree(dir), [path.basename(item)], `${item} ${overwrite}`)
      assert.deepEqual(tree(at("밖")).filter((f) => f.endsWith("내 것.txt")), before)
      fs.rmSync(dir, { recursive: true })
    }
  }
  await engine.extract({ archive, dest: dir })
  assert.deepEqual(tree(dir), ["a.txt", "b.txt", "ok", "ok\\d.txt", "사진", "사진\\c.txt"])
})

test("folders with names Windows cannot have can be extracted from", async () => {
  const names = ["Vol. 1.", "2024: 사진", "aux"]
  const archive = put(at("odd.zip"), oldZip(names.map((n) => [`${n}/안.txt`, n])))
  for (const n of names) {
    await engine.extract({ archive, items: [`${n}\\안.txt`], base: n, dest: at("odd"), overwrite: "overwrite" })
    assert.equal(read("odd", "안.txt"), n)
  }
})

test("names that differ only in upper and lower case stay two files", async () => {
  const twins = (name) => put(at(name), oldZip([["README.txt", "BIG"], ["readme.txt", "small"], ["Docs/a.txt", "1"], ["docs/a.txt", "2"]]))
  const archive = twins("twins.zip")
  assert.equal((await engine.readItem({ archive, item: "readme.txt" })).toString(), "small")
  for (const overwrite of ["rename", "overwrite", "skip"]) {
    const dest = at(`twins-${overwrite}`)
    await engine.extract({ archive, dest, overwrite })
    const texts = tree(dest).filter((f) => f.endsWith(".txt")).map((f) => fs.readFileSync(path.join(dest, f), "utf8"))
    assert.deepEqual(texts.sort(), ["1", "2", "BIG", "small"], overwrite)
  }
  await engine.extract({ archive, items: ["readme.txt"], dest: at("twin"), overwrite: "overwrite" })
  assert.deepEqual([tree(at("twin")), read("twin", "readme.txt")], [["readme.txt"], "small"])
  await engine.remove({ archive, items: ["readme.txt", "docs"] })
  assert.deepEqual((await paths(archive)).sort(), ["Docs\\a.txt", "README.txt"])
  const other = twins("twins2.zip")
  await engine.rename({ archive: other, item: "readme.txt", name: "새 이름.txt" })
  assert.deepEqual((await paths(other)).sort(), ["Docs\\a.txt", "README.txt", "docs\\a.txt", "새 이름.txt"].sort())
  await engine.replaceItem({ archive: other, item: "README.txt", file: put(at("changed.txt"), "changed"), format: "zip" })
  await engine.replaceItem({ archive: other, item: "docs\\a.txt", file: at("changed.txt"), format: "zip" })
  assert.equal((await engine.readItem({ archive: other, item: "README.txt" })).toString(), "changed")
  assert.equal((await engine.readItem({ archive: other, item: "Docs\\a.txt" })).toString(), "1")
})

test("the last of several versions in a TAR counts, elsewhere all are kept", async () => {
  const same = put(at("same.zip"), oldZip([["a.txt", "one"], ["a.txt", "two"]]))
  await engine.extract({ archive: same, dest: at("same"), overwrite: "overwrite" })
  assert.deepEqual(tree(at("same")).map((f) => read("same", f)).sort(), ["one", "two"])
  const tar = (file, ...args) => execFileSync("C:/Windows/System32/tar.exe", [...args, file], { cwd: at("same") })
  put(at("same", "v.txt"), "old")
  tar("v.txt", "-cf", at("same.tar"))
  put(at("same", "v.txt"), "new")
  tar("v.txt", "-rf", at("same.tar"))
  assert.equal((await paths(at("same.tar"))).length, 2)
  for (const overwrite of ["rename", "overwrite"]) {
    await engine.extract({ archive: at("same.tar"), dest: at(`tar-${overwrite}`), overwrite })
    assert.deepEqual([tree(at(`tar-${overwrite}`)), read(`tar-${overwrite}`, "v.txt")], [["v.txt"], "new"])
  }
  // Also next to names that differ only in upper and lower case.
  for (const n of ["README", "readme"]) {
    put(at("same", n), n)
    tar(n, "-rf", at("same.tar"))
    fs.rmSync(at("same", n))
  }
  for (const [items, count] of [[[], 3], [["v.txt", "readme"], 2]]) {
    const dest = `tar-mixed-${count}`
    await engine.extract({ archive: at("same.tar"), items, dest: at(dest), overwrite: "overwrite" })
    assert.equal(read(dest, "v.txt"), "new")
    assert.deepEqual(tree(at(dest)).map((f) => read(dest, f)).sort(), count === 3 ? ["README", "new", "readme"] : ["new", "readme"])
  }
})

test("adding never replaces a file in the archive without asking", async () => {
  const archive = await make("asked.zip")
  const added = put(at("new", "Root.txt"), "newer")
  const folder = path.dirname(put(at("new", "새 폴더", "안녕.txt"), "바뀜"))
  put(at("new", "새 폴더", "처음.txt"), "처음")
  for (const files of [[added], [folder], [added, folder]]) await assert.rejects(engine.add({ archive, files, format: "zip" }), code("TAKEN"))
  assert.equal((await engine.readItem({ archive, item: "root.txt" })).toString(), "root")
  await engine.add({ archive, files: [added, folder], format: "zip", replace: true })
  assert.deepEqual((await paths(archive)).filter((p) => p.endsWith(".txt")).sort(), ["Root.txt", "새 폴더\\안녕.txt", "새 폴더\\처음.txt", "새 폴더\\하위\\[a] b.txt"].sort())
  assert.equal((await engine.readItem({ archive, item: "새 폴더\\안녕.txt" })).toString(), "바뀜")
})

test("a cancelled job leaves nothing behind and the archive as it was", async () => {
  const dir = path.dirname(put(at("취소", "큰 파일.bin"), require("node:crypto").randomBytes(40e6)))
  await engine.add({ archive: at("취소", "작은.zip"), files: [at("src", "root.txt")], format: "zip" })
  const before = fs.readFileSync(at("취소", "작은.zip"))
  const names = tree(dir)
  const stopped = async (job) => {
    const ctl = new AbortController()
    let seen = false
    const watch = setInterval(() => {
      // As soon as the engine has begun to write.
      seen ||= tree(dir).length > names.length
      if (seen) ctl.abort()
    }, 5)
    await assert.rejects(job({ signal: ctl.signal }), code("CANCELLED"))
    clearInterval(watch)
    assert.ok(seen)
    assert.deepEqual(tree(dir), names)
  }
  const files = [at("취소", "큰 파일.bin")]
  await stopped((ctx) => engine.add({ archive: at("취소", "새것.zip"), files, format: "zip", level: 9, create: true }, ctx))
  await stopped((ctx) => engine.add({ archive: at("취소", "새것.7z"), files, format: "7z", volume: "5m", create: true }, ctx))
  await stopped((ctx) => engine.add({ archive: at("취소", "작은.zip"), files, format: "zip", level: 9 }, ctx))
  assert.deepEqual(fs.readFileSync(at("취소", "작은.zip")), before)
})

test("unpacking that is stopped leaves no file behind and the old files as they were", async () => {
  const dir = at("풀다 멈춤")
  const archive = at("풀다 멈춤.zip")
  put(path.join(dir, "큰.bin"), require("node:crypto").randomBytes(60e6))
  await engine.add({ archive, files: [path.join(dir, "큰.bin")], format: "zip", level: 0 })
  fs.writeFileSync(path.join(dir, "큰.bin"), "mine")
  for (const overwrite of ["rename", "overwrite"]) {
    const ctl = new AbortController()
    const unpacking = () => fs.readdirSync(dir).some((n) => n.startsWith(".dotori-") && fs.existsSync(path.join(dir, n, "0", "큰.bin")))
    const watch = setInterval(() => unpacking() && ctl.abort(), 2)
    await assert.rejects(engine.extract({ archive, dest: dir, overwrite }, { signal: ctl.signal }), code("CANCELLED"))
    clearInterval(watch)
    assert.deepEqual(tree(dir), ["큰.bin"])
    assert.equal(fs.readFileSync(path.join(dir, "큰.bin"), "utf8"), "mine")
  }
  await engine.extract({ archive, dest: dir, overwrite: "skip" })
  assert.equal(fs.readFileSync(path.join(dir, "큰.bin"), "utf8"), "mine")
  await engine.extract({ archive, dest: dir, overwrite: "overwrite" })
  assert.equal(fs.statSync(path.join(dir, "큰.bin")).size, 60e6)
})

test("a damaged file does not cost the others", async () => {
  const dir = at("일부 손상")
  put(path.join(dir, "나.txt"), "BROKEN-CONTENT")
  const archive = at("일부 손상.zip")
  await engine.add({ archive, files: [at("src", "root.txt"), path.join(dir, "나.txt"), at("src", "새 폴더")], format: "zip", level: 0 })
  const data = fs.readFileSync(archive)
  data.write("broken", data.indexOf("BROKEN-CONTENT"))
  fs.writeFileSync(archive, data)
  for (const [n, job] of [["모두", {}], ["고른 것", { items: ["root.txt", "나.txt", "새 폴더"] }], ["새 폴더로", { own: true }], ["덮어쓰기", { overwrite: "overwrite" }]]) {
    await assert.rejects(engine.extract({ archive, dest: path.join(dir, n), ...job }), code("DAMAGED"))
    const out = job.own ? path.join(dir, n, "일부 손상") : path.join(dir, n)
    assert.equal(fs.readFileSync(path.join(out, "root.txt"), "utf8"), "root")
    assert.equal(fs.readFileSync(path.join(out, "새 폴더", "안녕.txt"), "utf8"), "안녕하세요")
    assert.ok(!fs.readdirSync(path.dirname(out)).some((n) => n.startsWith(".dotori-")))
  }
})

test("an archive is not replaced by a file of its own name that comes out of it", async () => {
  for (const [n, job] of [["모두", {}], ["고른 것", { items: ["겹.zip"] }], ["대소문자", { upper: true }]]) {
    const archive = put(at("겹", n, job.upper ? "겹.ZIP" : "겹.zip"), oldZip([["겹.zip", "inner"], ["precious.txt", "precious"]]))
    const whole = fs.readFileSync(archive)
    await engine.extract({ archive, items: job.items ?? [], dest: path.dirname(archive), overwrite: "overwrite" })
    assert.deepEqual(fs.readFileSync(archive), whole)
    assert.ok(tree(path.dirname(archive)).some((f) => fs.readFileSync(path.join(path.dirname(archive), f), "utf8") === "inner"), n)
  }
})

test("a damaged file does not take the place of a good one", async () => {
  const files = ["a", "b", "c"].map((n) => put(at("멀쩡", "d", `${n}.txt`), `${n.toUpperCase()}-CONTENT`))
  const archive = at("Wrong password 디스크 공간 쓰기 방지.zip")
  for (const password of ["", "pw"]) {
    await engine.add({ archive, files: [path.dirname(files[0])], format: "zip", level: 0, create: true, password })
    const data = fs.readFileSync(archive)
    // The second of the three files: its contents are plain, or right before the next header.
    const i = password ? data.indexOf("PK\x03\x04", data.indexOf("d/b.txt")) - 14 : data.indexOf("B-CONTENT")
    data[i] ^= 1
    fs.writeFileSync(archive, data)
    for (const [n, job, sub] of [["모두", {}, "d"], ["안에서", { items: ["d\\a.txt", "d\\b.txt", "d\\c.txt"], base: "d" }, ""]]) {
      const dir = (...p) => at(`멀쩡한 쪽 ${password}`, n, sub, ...p)
      for (const f of ["a.txt", "b.txt"]) put(dir(f), "mine")
      await assert.rejects(engine.extract({ archive, dest: at(`멀쩡한 쪽 ${password}`, n), overwrite: "overwrite", password, ...job }), code("DAMAGED"))
      assert.deepEqual(["a.txt", "b.txt", "c.txt"].map((f) => fs.readFileSync(dir(f), "utf8")), ["A-CONTENT", "mine", "C-CONTENT"])
      assert.ok(!fs.readdirSync(at(`멀쩡한 쪽 ${password}`, n)).some((f) => f.startsWith(".dotori-")))
      // Files that are skipped are not looked at, so their damage does not matter.
      await engine.extract({ archive, dest: at(`멀쩡한 쪽 ${password}`, n), overwrite: "skip", password, ...job }).catch((e) => assert.ok(sub === "", e))
    }
    fs.rmSync(archive)
  }
})

test("when the engine is ended from outside, no file is cut off", async () => {
  const archive = at("끝남.zip")
  await engine.add({ archive, files: [put(at("끝남", "big.bin"), require("node:crypto").randomBytes(200e6))], format: "zip", level: 0 })
  for (const there of [true, false]) {
    const dir = at(`끝남 ${there}`)
    if (there) put(path.join(dir, "big.bin"), "mine")
    const job = engine.extract({ archive, dest: dir, overwrite: "overwrite" }).then(() => null, (e) => e)
    const begun = () => fs.existsSync(dir) && fs.readdirSync(dir, { recursive: true }).some((f) => (there ? /^\.dotori-.*big\.bin$/ : /^big\.bin$/).test(f))
    while (!begun()) await new Promise((r) => setTimeout(r, 1))
    lastEngine.kill()
    assert.ok(await job, "it was too late to end the engine")
    if (there) assert.deepEqual(fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")), ["mine"])
    else assert.ok(!fs.existsSync(dir))
  }
})

test("a file that cannot be put in its place is named, and the others are unpacked", async () => {
  const archive = put(at("자리.zip"), oldZip([["a.txt", "new"], ["b.txt", "new"], ["c.txt", "new"], ["d/e.txt", "new"]]))
  // A folder where a file should go, and a file where a folder should go.
  fs.mkdirSync(at("자리", "b.txt"), { recursive: true })
  put(at("자리", "d"), "mine")
  put(at("자리", "c.txt"), "old")
  await assert.rejects(engine.extract({ archive, dest: at("자리"), overwrite: "overwrite" }), (e) => e.code === "CONFLICT" && /b\.txt.*1개/.test(e.message))
  assert.deepEqual([read("자리", "a.txt"), read("자리", "c.txt"), read("자리", "d")], ["new", "new", "mine"])
  // A file that another program has open.
  for (const n of ["a.txt", "b.txt", "c.txt"]) put(at("쓰는 중", n), "old")
  const holder = spawn("powershell", ["-NoProfile", "-Command", "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None'); 'held'; Start-Sleep 60"], { env: { ...process.env, HELD: at("쓰는 중", "b.txt") } })
  try {
    await new Promise((done) => holder.stdout.once("data", done))
    await assert.rejects(engine.extract({ archive, dest: at("쓰는 중"), overwrite: "overwrite" }), (e) => e.code === "BUSY" && e.message.includes('"b.txt"'))
  } finally {
    holder.kill()
    await new Promise((done) => holder.once("close", done))
  }
  assert.deepEqual(["a.txt", "b.txt", "c.txt"].map((n) => read("쓰는 중", n)), ["new", "old", "new"])
  assert.equal(read("쓰는 중", "d", "e.txt"), "new")
  assert.ok(!fs.readdirSync(at("쓰는 중")).some((n) => n.startsWith(".dotori-")))
})

test("links in an archive still work after unpacking", { skip: noLinks }, async () => {
  put(at("창", "Users", "me.txt"), "me")
  fs.symlinkSync(at("창", "Users"), at("창", "Documents and Settings"), "junction")
  const archive = at("창.wim")
  execFileSync(engine.locateEngine(), ["a", archive, "-snl", at("창", "*")])
  fs.mkdirSync(at("창 나옴"))
  await engine.extract({ archive, dest: at("창 나옴") })
  assert.deepEqual(fs.readdirSync(at("창 나옴", "Documents and Settings")), ["me.txt"])
})

test("a folder is not copied or moved into itself through a link", { skip: noLinks }, async () => {
  put(at("돌기", "a", "X", "sub", "f.txt"), "mine")
  fs.mkdirSync(at("돌기", "b"))
  fs.symlinkSync(at("돌기", "a", "X", "sub"), at("돌기", "b", "X"), "junction")
  for (const move of [false, true]) await assert.rejects(engine.transferFiles({ files: [at("돌기", "a", "X")], dest: at("돌기", "b"), move }), code("CONFLICT"))
  assert.deepEqual(tree(at("돌기", "a")), ["X", "X\\sub", "X\\sub\\f.txt"])
})

test("a folder that is a link to another folder takes files like any other", { skip: noLinks }, async () => {
  const archive = await make("link.zip")
  fs.mkdirSync(at("진짜", "새 폴더"), { recursive: true })
  fs.mkdirSync(at("연결된 곳"))
  fs.symlinkSync(at("진짜"), at("바로 가기"), "junction")
  fs.symlinkSync(at("연결된 곳"), at("진짜", "새 폴더", "하위"), "junction")
  for (const overwrite of ["rename", "overwrite", "skip"]) await engine.extract({ archive, dest: at("바로 가기"), overwrite })
  assert.ok(fs.lstatSync(at("바로 가기")).isSymbolicLink() && fs.lstatSync(at("진짜", "새 폴더", "하위")).isSymbolicLink())
  assert.equal(read("진짜", "root.txt"), "root")
  assert.equal(read("연결된 곳", "[a] b.txt"), "deep")
})

test("only parts that belong together go together", async () => {
  const bin = put(at("parts", "in.bin"), require("node:crypto").randomBytes(250 * 1024))
  await engine.add({ archive: at("parts", "a.7z"), files: [bin], format: "7z", volume: "100k", create: true })
  for (const n of ["a.7z.005", "a.r00", "a.part1.rar", "a.part2.rar", "a.part4.rar", "b.part1.rar"]) put(at("parts", n), "x")
  const parts = async (n) => (await engine.partsOf(at("parts", n))).map((f) => path.basename(f))
  assert.deepEqual(await parts("a.7z.001"), ["a.7z.001", "a.7z.002", "a.7z.003"])
  assert.deepEqual(await parts("a.part1.rar"), ["a.part1.rar", "a.part2.rar"])
  assert.deepEqual(await parts("a.r00"), ["a.r00"])
  assert.equal(engine.firstPart(at("parts", "a.7z.003")), at("parts", "a.7z.001"))
  assert.equal(engine.firstPart(at("parts", "a.part2.rar")), at("parts", "a.part1.rar"))
  for (const n of ["a.7z.001", "a.part1.rar", "in.bin", "없는 것.002"]) assert.equal(engine.firstPart(at("parts", n)), at("parts", n))
})

test("a self-extracting archive in parts: its own name comes back, and its parts are not written over", async () => {
  const files = [at("parts", "in.bin")]
  const job = { archive: at("exe", "self.exe"), files, format: "7z", volume: "100k", sfx: true, create: true }
  assert.equal(await engine.add(job), at("exe", "self.exe"))
  assert.deepEqual(tree(at("exe")), ["self.7z.001", "self.7z.002", "self.7z.003", "self.exe"])
  fs.rmSync(at("exe", "self.exe"))
  await assert.rejects(engine.add(job), code("EXISTS"))
  for (const n of ["self.7z.001", "self.7z.002"]) fs.rmSync(at("exe", n))
  await assert.rejects(engine.add(job), code("EXISTS"))
  assert.equal(await engine.add({ ...job, unique: true }), at("exe", "self_1.exe"))
  assert.equal(await engine.add({ ...job, sfx: false, archive: at("exe", "vol.7z") }), at("exe", "vol.7z.001"))
})

test("a TAR that starts every name with ./ gets its own folder when it needs one", async () => {
  put(at("점", "여럿", "a.txt"), "a")
  put(at("점", "여럿", "b.txt"), "b")
  put(at("점", "하나", "in", "a.txt"), "a")
  // The tar of Windows knows only the letters of the system's own language.
  for (const n of ["여럿", "하나"]) fs.writeFileSync(at("점", `${n}.tar`), execFileSync("C:/Windows/System32/tar.exe", ["-cf", "-", "."], { cwd: at("점", n) }))
  assert.equal(await engine.extract({ archive: at("점", "여럿.tar"), dest: at("점-out"), smart: true }), at("점-out", "여럿"))
  assert.equal(await engine.extract({ archive: at("점", "하나.tar"), dest: at("점-out"), smart: true }), at("점-out"))
  assert.deepEqual(tree(at("점-out")), ["in", "in\\a.txt", "여럿", "여럿\\a.txt", "여럿\\b.txt"])
})

test("a name made up for a second file never takes the place of a file of the user", async () => {
  const archive = put(at("made-up.zip"), oldZip([["README.txt", "BIG"], ["readme.txt", "small"], ["a.txt", "1"], ["a.txt", "2"], ["b.txt", "archive"]]))
  for (const overwrite of ["overwrite", "skip"]) {
    const dir = `made-up-${overwrite}`
    for (const n of ["readme_1.txt", "a_1.txt", "b.txt"]) put(at(dir, n), "mine")
    await engine.extract({ archive, dest: at(dir), overwrite })
    assert.deepEqual([read(dir, "readme_1.txt"), read(dir, "a_1.txt"), read(dir, "b.txt")], ["mine", "mine", overwrite === "skip" ? "mine" : "archive"])
    const texts = tree(at(dir)).map((f) => read(dir, f))
    for (const t of ["BIG", "small", "1", "2"]) assert.ok(texts.includes(t), `${overwrite}: ${t}`)
  }
})

test("overwriting replaces read-only files, whichever way the files get there", async () => {
  for (const [name, files, items, base] of [["ro1.zip", [["a.txt", "new"], ["b.txt", "b"]], [], ""], ["ro2.zip", [["a.txt", "new"], ["B.txt", "b"], ["b.txt", "c"]], [], ""], ["ro3.zip", [["d/a.txt", "new"], ["d/b.txt", "b"]], ["d\\a.txt", "d\\b.txt"], "d"]]) {
    const dir = name.replace(".zip", "")
    fs.chmodSync(put(at(dir, "a.txt"), "old"), 0o444)
    await engine.extract({ archive: put(at(name), oldZip(files)), items, base, dest: at(dir), overwrite: "overwrite" })
    assert.equal(read(dir, "a.txt"), "new")
    assert.equal(tree(at(dir)).length, files.length)
  }
})

test("folders with long paths work like any other", async () => {
  const long = at(...Array(5).fill("아주 긴 폴더 이름이 이어지는 경우를 시험하는 폴더 ".repeat(2).trim()))
  assert.ok(long.length > 260)
  fs.mkdirSync(long, { recursive: true })
  const archive = path.join(long, "a.zip")
  await engine.add({ archive, files: sources(), format: "zip", create: true })
  await engine.add({ archive, files: [at("big.bin")], format: "zip" })
  await engine.remove({ archive, items: ["root.txt"] })
  await engine.rename({ archive, item: "big.bin", name: "큰 것.bin" })
  assert.deepEqual((await paths(archive)).filter((p) => !p.includes("\\")).sort(), ["새 폴더", "큰 것.bin"])
  await engine.extract({ archive, items: ["새 폴더\\안녕.txt"], base: "새 폴더", dest: path.join(long, "out") })
  assert.deepEqual(tree(path.join(long, "out")), ["안녕.txt"])
})

test("where not everything is allowed, an archive is never lost", { skip: noNtfs }, async () => {
  const extra = put(at("extra.txt"), "extra")
  const whole = await make("src.zip")
  // Everyone is refused one right on the folder itself: making files (WD), or making folders (AD).
  const refuse = async (right, job) => {
    const dir = at(`막힘-${right}`)
    const archive = path.join(dir, "a.zip")
    fs.mkdirSync(dir)
    await engine.add({ archive, files: sources(), format: "zip" })
    if (right === "DE") execFileSync("icacls", [dir, "/deny", "*S-1-1-0:(OI)(IO)(DE)", "/deny", "*S-1-1-0:(DC)"])
    else execFileSync("icacls", [dir, "/deny", `*S-1-1-0:(${right})`])
    try {
      await job(archive, dir)
    } finally {
      execFileSync("icacls", [dir, "/remove:d", "*S-1-1-0"])
    }
  }
  await refuse("WD", async (archive, dir) => {
    const before = fs.readFileSync(archive)
    // What goes into new folders is unpacked, and the rest is told.
    await assert.rejects(engine.extract({ archive: at("src.zip"), dest: dir }))
    assert.deepEqual(tree(dir).filter((n) => !n.startsWith("새 폴더")), ["a.zip"])
    fs.rmSync(path.join(dir, "새 폴더"), { recursive: true })
    for (const job of [
      () => engine.remove({ archive, items: ["root.txt"] }),
      () => engine.rename({ archive, item: "root.txt", name: "다른 이름.txt" }),
      () => engine.add({ archive, files: [extra], format: "zip" }),
      () => engine.replaceItem({ archive, item: "root.txt", file: extra, format: "zip" }),
      () => engine.add({ archive: path.join(dir, "new.zip"), files: [extra], format: "zip", create: true }),
    ]) {
      await assert.rejects(job())
      assert.deepEqual(tree(dir), ["a.zip"])
      assert.deepEqual(fs.readFileSync(archive), before)
    }
  })
  // A folder that does not show what is in it, and one where nothing can be renamed or deleted.
  await refuse("RD", async (archive, dir) => {
    const job = { archive: path.join(dir, "new.zip"), files: [extra], format: "zip", create: true }
    assert.equal(await engine.add(job), job.archive)
    await assert.rejects(engine.add(job), code("EXISTS"))
    assert.equal(await engine.add({ ...job, unique: true }), path.join(dir, "new_1.zip"))
    await engine.extract({ archive: whole, items: ["root.txt"], dest: dir })
  })
  assert.deepEqual(tree(at("막힘-RD")), ["a.zip", "new.zip", "new_1.zip", "root.txt"])
  await engine.test({ archive: at("막힘-RD", "new.zip") })
  await refuse("DE", async (archive, dir) => {
    const left = await engine.add({ archive: path.join(dir, "new.zip"), files: [extra], format: "zip", create: true }).then(() => null, (e) => e)
    assert.equal(left?.code, "LEFT")
    await engine.test({ archive: path.join(dir, left.message.match(/"(.+)"/)[1]) })
    await engine.extract({ archive: whole, dest: dir })
    assert.equal(fs.readFileSync(path.join(dir, "새 폴더", "안녕.txt"), "utf8"), "안녕하세요")
  })
  await refuse("AD", async (archive, dir) => {
    await engine.remove({ archive, items: ["root.txt"] })
    await engine.add({ archive, files: [extra], format: "zip" })
    await engine.add({ archive: path.join(dir, "new.zip"), files: [extra], format: "zip", create: true })
    assert.deepEqual(tree(dir), ["a.zip", "new.zip"])
    assert.ok((await paths(archive)).includes("extra.txt"))
    await engine.extract({ archive: whole, items: ["root.txt"], dest: dir })
    assert.equal(fs.readFileSync(path.join(dir, "root.txt"), "utf8"), "root")
  })
})

test("a file that arrives under the same name while an archive is made is left alone", async () => {
  const dir = at("끼어들기")
  const big = path.join(put(at("크다", "a.bin"), require("node:crypto").randomBytes(24e6)), "..")
  fs.mkdirSync(dir)
  const jobs = [
    ["a.zip", "a.zip.001", { format: "zip", level: 0, volume: "5m" }],
    ["b.zip", "b.zip.002", { format: "zip", level: 0, volume: "5m" }],
    ["c.tar.gz", "c.tar.gz", { format: "gzip", level: 1 }],
    ["d.exe", "d.7z.002", { format: "7z", level: 0, volume: "5m", sfx: true }],
  ]
  for (const stop of [true, false])
    for (const [name, foreign, options] of jobs) {
      const ctl = new AbortController()
      let there = false
      const job = engine.add({ archive: path.join(dir, name), files: [big], create: true, ...options }, { signal: ctl.signal, onProgress: () => {
        if (!there) fs.writeFileSync(path.join(dir, foreign), "someone else's")
        there = true
        if (stop) ctl.abort()
      } })
      const made = await job.catch((e) => e.code)
      assert.ok(there, name)
      assert.equal(read("끼어들기", foreign), "someone else's", `${name} ${stop}`)
      if (stop) assert.deepEqual([made, tree(dir)], ["CANCELLED", [foreign]])
      else {
        assert.match(path.basename(made), /^[a-d]_1\.|^[a-d]\.tar_1\./)
        if (name !== "d.exe") await engine.test({ archive: made })
      }
      for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n))
    }
  // Letters that mean something to a program are nothing special in a name.
  assert.equal(await engine.add({ archive: path.join(dir, "값 $& $1.zip"), files: [at("extra-name.txt")].map((f) => put(f, "x")), format: "zip", create: true }), path.join(dir, "값 $& $1.zip"))
  assert.deepEqual(tree(dir), ["값 $& $1.zip"])
})

test("a file that cannot be read is named, and the others are packed", { skip: noNtfs }, async () => {
  const dir = at("못 읽음")
  for (const n of ["가.txt", "나.txt", "잠긴 파일.txt"]) put(path.join(dir, "src", n), n)
  const locked = path.join(dir, "src", "잠긴 파일.txt")
  const partly = (e) => e.code === "PARTLY" && e.message.includes("잠긴 파일.txt")
  execFileSync("icacls", [locked, "/deny", "*S-1-1-0:(RD)"])
  try {
    for (const [name, format] of [["a.zip", "zip"], ["a.tar.gz", "gzip"]]) await assert.rejects(engine.add({ archive: path.join(dir, name), files: [path.join(dir, "src")], format, create: true }), partly)
    assert.deepEqual((await paths(path.join(dir, "a.zip"))).filter((p) => p.endsWith(".txt")).sort(), ["src\\가.txt", "src\\나.txt"])
    await assert.rejects(engine.add({ archive: path.join(dir, "a.zip"), files: [locked, path.join(dir, "src", "가.txt")], format: "zip" }), partly)
    assert.ok((await paths(path.join(dir, "a.zip"))).includes("가.txt"))
    // One that would take the place of a file in the archive must not cost the one that is there.
    const old = put(path.join(dir, "old.zip"), oldZip([["잠긴 파일.txt", "old"], ["b.txt", "b"]]))
    const before = fs.readFileSync(old)
    for (const replace of [false, true]) await assert.rejects(engine.add({ archive: old, files: [locked], format: "zip", replace }), code("BUSY"))
    assert.deepEqual(fs.readFileSync(old), before)
    fs.rmSync(old)
    await assert.rejects(engine.add({ archive: path.join(dir, "none.zip"), files: [locked], format: "zip", create: true }), partly)
    assert.deepEqual(fs.readdirSync(dir).sort(), ["a.tar.gz", "a.zip", "src"])
  } finally {
    execFileSync("icacls", [locked, "/remove:d", "*S-1-1-0"])
  }
})

test("two changes to one archive at the same time are made one after the other", async () => {
  const archive = put(at("동시", "a.zip"), oldZip(Array.from({ length: 12 }, (_, i) => [`${i}.txt`, "x".repeat(2000)])))
  await Promise.all(Array.from({ length: 10 }, (_, i) => engine.remove({ archive: i % 2 ? archive : archive.toUpperCase(), items: [`${i}.txt`] })))
  assert.deepEqual([await paths(archive), fs.readdirSync(at("동시")).map((n) => n.toLowerCase())], [["10.txt", "11.txt"], ["a.zip"]])
  await Promise.allSettled([engine.remove({ archive: at("동시", "none.zip"), items: ["a"] }), engine.remove({ archive, items: ["10.txt"] })])
  assert.deepEqual(await paths(archive), ["11.txt"])
})

test("every file keeps its own name and contents next to names that Windows takes for the same", async () => {
  // README is updated later on, and readme is a file of its own.
  for (const [n, text] of [["README", "old"], ["readme", "small"], ["README", "new"]]) {
    put(at("again", n), text)
    execFileSync("C:/Windows/System32/tar.exe", [fs.existsSync(at("again.tar")) ? "-rf" : "-cf", at("again.tar"), "-C", at("again"), n])
    fs.rmSync(at("again", n))
  }
  for (const overwrite of ["rename", "overwrite", "skip"]) {
    const dir = `again-${overwrite}`
    await engine.extract({ archive: at("again.tar"), dest: at(dir), overwrite })
    assert.deepEqual([read(dir, "README"), tree(at(dir)).map((f) => read(dir, f)).sort()], ["new", ["new", "small"]])
  }
  const archive = put(at("real.zip"), oldZip([["d/README", "BIG"], ["d/readme", "small"], ["d/readme_1", "real"], ["d/con.txt", "device"], ["d/a.txt", "1"]]))
  for (const [i, job] of [{}, { items: ["d"] }, { items: ["d\\README", "d\\readme", "d\\readme_1", "d\\con.txt", "d\\a.txt"], base: "d" }].entries())
    for (const overwrite of ["overwrite", "skip"]) {
      const dest = at(`real-${i}-${overwrite}`)
      const inner = job.base ? dest : path.join(dest, "d")
      await engine.extract({ archive, dest, overwrite, ...job })
      const texts = () => fs.readdirSync(inner).map((n) => fs.readFileSync(path.join(inner, n), "utf8")).sort()
      assert.equal(fs.readFileSync(path.join(inner, "readme_1"), "utf8"), "real")
      assert.deepEqual(texts(), ["1", "BIG", "device", "real", "small"])
      // Again: only the file that has no name of its own on this disk may come a second time.
      await engine.extract({ archive, dest, overwrite, ...job })
      assert.deepEqual(texts().filter((t) => t !== "small"), ["1", "BIG", "device", "real"])
    }
  await engine.extract({ archive, items: ["d\\readme"], base: "d", dest: at("real-one"), overwrite: "overwrite" })
  assert.deepEqual([tree(at("real-one")), read("real-one", "readme")], [["readme"], "small"])
})

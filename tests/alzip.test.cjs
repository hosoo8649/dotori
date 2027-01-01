const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const engine = require("../electron/engine.cjs")

const PASSWORD = "test1234"
const sample = (name) => path.join(__dirname, "samples", name)
const locked = (name) => /^(enc_|lea|zip20)/.test(name)
let root
const at = (...p) => path.join(root, ...p)
before(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), "dotori-alzip-"))))
after(() => fs.rmSync(root, { recursive: true, force: true }))

// { "path": "sha1" } of everything below a folder.
const contents = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name))
      .sort()
      .map((f) => [path.relative(dir, f), crypto.createHash("sha1").update(fs.readFileSync(f)).digest("hex")])
  )
async function unpack(name, extra = {}) {
  const dest = at(`${name}-${crypto.randomUUID().slice(0, 4)}`)
  await engine.extract({ archive: sample(name), dest, password: locked(name) ? PASSWORD : undefined, ...extra })
  return dest
}

test("every sample opens, passes its own checksums and unpacks to the listed sizes", async () => {
  const names = fs.readdirSync(path.join(__dirname, "samples")).filter((n) => /\.(alz|egg)$/.test(n) && !/vol[2-9]/.test(n))
  assert.ok(names.length >= 24)
  for (const name of names) {
    const password = locked(name) ? PASSWORD : undefined
    const info = await engine.openArchive(sample(name), password)
    assert.equal(info.type, path.extname(name).slice(1), name)
    assert.equal(info.writable, false)
    assert.equal(info.encrypted, locked(name), name)
    await engine.test({ archive: sample(name), password })
    const dest = await unpack(name)
    const files = info.entries.filter((e) => !e.folder)
    assert.equal(Object.keys(contents(dest)).length, files.length, name)
    for (const e of files) assert.equal(fs.statSync(path.join(dest, e.path)).size, e.size, `${name}: ${e.path}`)
  }
})

test("the same files come out whichever way they were packed", async () => {
  const same = async (names) => {
    const [first, ...rest] = await Promise.all(names.map(async (n) => contents(await unpack(n))))
    assert.ok(Object.keys(first).length > 0)
    rest.forEach((c, i) => assert.deepEqual(c, first, `${names[i + 1]} differs from ${names[0]}`))
  }
  await same(["store5.egg", "deflate5.egg", "lzma5.egg", "optimal5.egg"])
  await same(["lea128.egg", "lea256.egg"])
  await same(["normal.alz", "zip20.alz"])
})

test("Korean names are readable", async () => {
  const names = (await engine.openArchive(sample("normal.alz"))).entries.map((e) => e.path)
  assert.ok(names.some((n) => /[가-힣]{2}/.test(n)), names.join())
  assert.ok(!names.some((n) => /�/.test(n)))
})

test("passwords: missing, wrong, right, and picked from saved ones", async () => {
  for (const name of ["enc_deflate.alz", "enc_zip20.egg", "enc_aes256.egg", "lea128.egg"]) {
    const archive = sample(name)
    const dest = at(`locked-${name}`)
    await assert.rejects(engine.extract({ archive, dest }), (e) => e.code === "PASSWORD_REQUIRED", name)
    await assert.rejects(engine.extract({ archive, dest, password: "nope" }), (e) => e.code === "WRONG_PASSWORD", name)
    assert.ok(!fs.existsSync(dest), `${name} left files behind`)
    assert.ok(!fs.readdirSync(root).some((n) => n.startsWith(".dotori-")), `${name} left files behind`)
    assert.equal(await engine.matchPassword({ archive, passwords: ["a", "암호", PASSWORD, "b"] }), PASSWORD, name)
    assert.equal(await engine.matchPassword({ archive, passwords: ["a", "b"] }), null, name)
  }
})

test("archives in several parts: joined, and a missing or later part is named", async () => {
  for (const [first, second, folder] of [["split_store.vol1.egg", "split_store.vol2.egg", "egg"], ["split_store.alz", "split_store.a00", "alz"]]) {
    fs.mkdirSync(at(folder))
    const parts = fs.readdirSync(path.join(__dirname, "samples")).filter((n) => n.startsWith("split_store.") && (folder === "egg") === n.endsWith(".egg"))
    for (const n of parts) fs.copyFileSync(sample(n), at(folder, n))
    const info = await engine.openArchive(at(folder, first))
    assert.equal(info.volumes, parts.length)
    assert.equal(info.physicalSize, parts.reduce((sum, n) => sum + fs.statSync(sample(n)).size, 0))
    fs.renameSync(at(folder, second), at(folder, "away"))
    await assert.rejects(engine.openArchive(at(folder, first)), (e) => e.code === "MISSING_PART" && e.message.includes(second), first)
    fs.renameSync(at(folder, "away"), at(folder, second))
    // Parts of other archives with a similar name are not theirs.
    for (const n of ["split_store.r00", "split_store.z01", "split_store.vol9.egg"]) if (!parts.includes(n)) fs.writeFileSync(at(folder, n), "")
    assert.deepEqual((await engine.partsOf(at(folder, first))).map((f) => path.basename(f)).sort(), [...parts].sort())
  }
  await assert.rejects(engine.openArchive(at("egg", "split_store.vol2.egg")), (e) => e.code === "MISSING_PART" && e.message.includes("split_store.vol1.egg"))
})

test("a selection, the folder being viewed, overwriting and previews work as in other formats", async () => {
  const archive = sample("dir_tree.alz")
  const { entries } = await engine.openArchive(archive)
  const inner = entries.find((e) => !e.folder && e.path.includes("\\"))
  const base = path.win32.dirname(inner.path)
  const dest = at("selection")
  for (const overwrite of ["rename", "rename", "skip"]) await engine.extract({ archive, items: [inner.path], base, dest, overwrite })
  const { name, ext, base: file } = path.parse(inner.path)
  assert.deepEqual(fs.readdirSync(dest).sort(), [file, `${name}_1${ext}`].sort())
  assert.deepEqual(await engine.readItem({ archive, item: inner.path, limit: 1e6 }), fs.readFileSync(path.join(dest, file)))
  await assert.rejects(engine.readItem({ archive: sample("bzip2_big.egg"), item: (await engine.openArchive(sample("bzip2_big.egg"))).entries[0].path, limit: 10 }), (e) => e.code === "TOO_BIG")
})

test("dates and the mark of a downloaded file are kept", async () => {
  fs.copyFileSync(sample("deflate5.egg"), at("web.egg"))
  fs.writeFileSync(`${at("web.egg")}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n")
  const { entries } = await engine.openArchive(at("web.egg"))
  await engine.extract({ archive: at("web.egg"), dest: at("web") })
  for (const e of entries.filter((x) => !x.folder)) {
    assert.match(fs.readFileSync(`${at("web", e.path)}:Zone.Identifier`, "utf8"), /ZoneId=3/)
    assert.ok(Math.abs(fs.statSync(at("web", e.path)).mtime - new Date(e.modified)) < 2000, e.path)
  }
  await engine.extract({ archive: at("web.egg"), dest: at("plain"), keepOrigin: false })
  assert.throws(() => fs.readFileSync(`${at("plain", entries.find((x) => !x.folder).path)}:Zone.Identifier`))
})

test("damaged files give an error, never wrong contents", async () => {
  let seed = 3
  const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
  const runs = []
  for (const name of ["optimal5.egg", "solid.egg", "deflate_empty.alz", "enc_aes256.egg"]) {
    const whole = Object.values(contents(await unpack(name)))
    for (let i = 0; i < 12; i++) {
      const data = fs.readFileSync(sample(name))
      for (let k = 0; k < 6; k++) data[4 + random(data.length - 4)] = random(256)
      const [file, dest] = [at(`bad-${i}-${name}`), at(`bad-out-${i}-${name}`)]
      fs.writeFileSync(file, data)
      runs.push(async () => {
        try {
          await engine.extract({ archive: file, dest, password: locked(name) ? PASSWORD : undefined })
        } catch (e) {
          assert.ok(["DAMAGED", "UNSUPPORTED", "WRONG_PASSWORD", "PASSWORD_REQUIRED", "MISSING_PART", "NOT_ARCHIVE"].includes(e.code), `${name}: ${e.code} ${e.message}`)
          return
        }
        for (const sum of Object.values(contents(dest))) assert.ok(whole.includes(sum), `${name} gave wrong contents`)
      })
    }
  }
  while (runs.length) await Promise.all(runs.splice(0, 6).map((r) => r()))
})

test("a .egg that is really something else goes to 7-Zip, and cancelling works", async () => {
  fs.writeFileSync(at("a.txt"), "x")
  await engine.add({ archive: at("python.egg"), files: [at("a.txt")], format: "zip" })
  assert.equal((await engine.openArchive(at("python.egg"))).type, "zip")
  await assert.rejects(engine.test({ archive: sample("store5.egg") }, { signal: AbortSignal.abort() }), (e) => e.code === "CANCELLED")
})

const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const engine = require("../electron/engine.cjs")
const oldZip = require("./old-zip.cjs")

let root
const at = (...p) => path.join(root, ...p)
const NAMES = ["가나다.txt", "그림.bin", "보고서.txt", "빈 파일.txt"]
const sum = (file) => crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex")

before(async () => {
  root = fs.mkdtempSync(path.join(process.env.DOTORI_TEST_DIR || os.tmpdir(), "dotori-repair-"))
  fs.mkdirSync(at("원본", "폴더"), { recursive: true })
  fs.writeFileSync(at("원본", NAMES[0]), "가나다라마바사\n".repeat(3000))
  fs.writeFileSync(at("원본", NAMES[1]), crypto.randomBytes(300000))
  fs.writeFileSync(at("원본", NAMES[2]), Array.from({ length: 9000 }, (_, i) => `${i} ${i * 7919}`).join("\n"))
  fs.writeFileSync(at("원본", NAMES[3]), "")
  fs.writeFileSync(at("원본", "폴더", "안.txt"), "inside ".repeat(500))
  await engine.add({ archive: at("good.zip"), files: fs.readdirSync(at("원본")).map((n) => at("원본", n)), format: "zip" })
})
after(() => fs.rmSync(root, { recursive: true, force: true }))

const good = () => fs.readFileSync(at("good.zip"))
// Where each file starts and where its data starts, read from the intact ZIP.
function places(zip) {
  const list = []
  for (let p = zip.indexOf("PK\x03\x04"); p >= 0; ) {
    const [nameLength, extraLength, size] = [zip.readUInt16LE(p + 26), zip.readUInt16LE(p + 28), zip.readUInt32LE(p + 18)]
    const data = p + 30 + nameLength + extraLength
    const coding = zip.readUInt16LE(p + 6) & 0x800 ? "utf-8" : "euc-kr"
    list.push({ name: new TextDecoder(coding).decode(zip.subarray(p + 30, p + 30 + nameLength)), start: p, data, size })
    p = zip.indexOf("PK\x03\x04", data + size)
  }
  return list
}
async function check(name, zip, { lost = [], password } = {}) {
  fs.writeFileSync(at(name), zip)
  const before = sum(at(name))
  const result = await engine.repair({ archive: at(name) })
  assert.equal(sum(at(name)), before, "the damaged file was changed")
  assert.deepEqual(result.lost.map((n) => n.replaceAll("\\", "/")).sort(), [...lost].sort())
  await engine.test({ archive: result.archive, password })
  const out = at(`out-${name}`)
  await engine.extract({ archive: result.archive, dest: out, password })
  const all = [...NAMES, "폴더/안.txt"].filter((n) => !lost.includes(n))
  assert.equal(result.saved, all.length)
  for (const n of all) assert.equal(sum(path.join(out, n)), sum(at("원본", n)), n)
  for (const n of lost) assert.ok(!fs.existsSync(path.join(out, n)), n)
  return result
}

test("a download that stopped early gives back every file that arrived", async () => {
  const zip = good()
  const list = places(zip)
  const last = list.at(-1)
  const cut = zip.subarray(0, last.data + Math.floor(last.size / 2))
  fs.writeFileSync(at("cut-check.zip"), cut)
  await assert.rejects(engine.test({ archive: at("cut-check.zip") }))
  await check("잘림.zip", cut, { lost: [last.name] })
})

test("without the list at the end nothing is lost", async () => {
  const zip = good()
  await check("no-list.zip", zip.subarray(0, zip.indexOf("PK\x01\x02")))
})

test("a file with broken data is left out and named, the others are kept", async () => {
  for (const name of ["보고서.txt", "그림.bin"]) {
    const zip = good()
    const { data, size } = places(zip).find((p) => p.name === name)
    zip.fill(0xaa, data + Math.floor(size / 2), data + Math.floor(size / 2) + 40)
    await check(`broken-${name.length}.zip`, zip, { lost: [name] })
  }
})

test("a broken header in front of a file is replaced from the list", async () => {
  const zip = good()
  zip.fill(0, places(zip)[1].start, places(zip)[1].start + 20)
  await check("header.zip", zip)
})

test("bytes missing in the middle cost only one file", async () => {
  const zip = good()
  const { name, data } = places(zip).find((p) => p.name === "그림.bin")
  await check("gap.zip", Buffer.concat([zip.subarray(0, data + 1000), zip.subarray(data + 5000)]), { lost: [name] })
})

test("a ZIP inside a broken ZIP is not mixed in", async () => {
  await engine.add({ archive: at("outer.zip"), files: [at("good.zip"), at("원본", "보고서.txt")], format: "zip", level: 0 })
  const zip = fs.readFileSync(at("outer.zip"))
  const inner = places(zip)[0]
  zip.fill(0xaa, inner.data + 200, inner.data + 240)
  fs.writeFileSync(at("outer-broken.zip"), zip)
  const result = await engine.repair({ archive: at("outer-broken.zip") })
  assert.deepEqual([result.saved, result.lost], [1, ["good.zip"]])
  assert.deepEqual((await engine.openArchive(result.archive)).entries.map((e) => e.path), ["보고서.txt"])
})

test("sizes written after the data are found again", async () => {
  // Programs that write to a pipe do it this way: zeros in front, the real sizes behind.
  const zip = good()
  const parts = []
  for (const p of places(zip)) {
    const head = Buffer.from(zip.subarray(p.start, p.data))
    if (p.size === 0) {
      parts.push(head)
      continue
    }
    const sizes = Buffer.concat([Buffer.from("PK\x07\x08"), head.subarray(14, 26)])
    head.writeUInt16LE(head.readUInt16LE(6) | 8, 6)
    head.fill(0, 14, 26)
    parts.push(head, zip.subarray(p.data, p.data + p.size), sizes)
  }
  await check("piped.zip", Buffer.concat(parts))
})

test("locked files stay locked and open with their password", async () => {
  await engine.add({ archive: at("locked.zip"), files: fs.readdirSync(at("원본")).map((n) => at("원본", n)), format: "zip", password: "secret pw" })
  const zip = fs.readFileSync(at("locked.zip"))
  const result = await check("locked-cut.zip", zip.subarray(0, zip.indexOf("PK\x01\x02")), { password: "secret pw" })
  assert.ok(result.locked >= 3)
})

test("other ways of packing are checked by the engine", async () => {
  const { execFileSync } = require("node:child_process")
  for (const method of ["LZMA", "BZip2", "Deflate64"]) {
    execFileSync(engine.locateEngine(), ["a", at(`${method}.zip`), ...fs.readdirSync(at("원본")).map((n) => at("원본", n)), `-mm=${method}`])
    const zip = fs.readFileSync(at(`${method}.zip`))
    const list = places(zip)
    const p = list.find((x) => x.name === "보고서.txt")
    zip.fill(0xaa, p.data + Math.floor(p.size / 2), p.data + Math.floor(p.size / 2) + 60)
    await check(`${method}-broken.zip`, zip, { lost: ["보고서.txt"] })
  }
})

test("the mark of a downloaded file goes along, and names do not collide", async (t) => {
  fs.writeFileSync(at("web.zip"), good())
  try {
    fs.writeFileSync(`${at("web.zip")}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n")
  } catch {
    return t.skip("not an NTFS drive")
  }
  const [a, b] = [await engine.repair({ archive: at("web.zip") }), await engine.repair({ archive: at("web.zip") })]
  assert.match(fs.readFileSync(`${a.archive}:Zone.Identifier`, "utf8"), /ZoneId=3/)
  assert.deepEqual([a, b].map((r) => path.basename(r.archive)), ["web (복구됨).zip", "web (복구됨)_1.zip"])
})

test("a file with nothing to save says so and leaves nothing behind", async () => {
  fs.mkdirSync(at("빈손"))
  fs.writeFileSync(at("빈손", "noise.zip"), crypto.randomBytes(50000))
  await assert.rejects(engine.repair({ archive: at("빈손", "noise.zip") }), (e) => e.code === "DAMAGED")
  await assert.rejects(engine.repair({ archive: at("빈손", "noise.zip") }, { signal: AbortSignal.abort() }), (e) => e.code === "CANCELLED")
  assert.deepEqual(fs.readdirSync(at("빈손")), ["noise.zip"])
})

test("any single damaged spot: what is saved is always correct", async () => {
  const zip = good()
  let seed = 7
  const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
  const originals = new Set([...NAMES, "폴더/안.txt"].map((n) => sum(at("원본", n))))
  let renamed = 0
  const starts = places(zip).map((p) => p.start)
  const list = zip.indexOf("PK\x01\x02")
  for (let i = 0; i < 45; i++) {
    const copy = Buffer.from(zip)
    // Anywhere, around the header of a file, and in the list at the end.
    const spot = [() => random(copy.length), () => starts[random(starts.length)] + random(60), () => list + random(copy.length - list)][i % 3]()
    for (let k = spot; k < Math.min(copy.length, spot + 1 + random(300)); k++) copy[k] = random(256)
    fs.writeFileSync(at("spot.zip"), copy)
    const { archive, saved: n, lost } = await engine.repair({ archive: at("spot.zip") })
    assert.equal(n + lost.length, 5, `spot ${spot}: ${n} saved, lost ${lost}`)
    assert.ok(n >= 4, `spot ${spot}: only ${n} saved`)
    await engine.extract({ archive, dest: at("spot-out"), overwrite: "overwrite" })
    // The damaged spot can be in a name, so the files are compared by what is in them.
    const out = fs.readdirSync(at("spot-out"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    assert.equal(out.length, n, `spot ${spot}`)
    for (const e of out) assert.ok(originals.has(sum(path.join(e.parentPath, e.name))), `spot ${spot}: ${e.name}`)
    renamed += out.filter((e) => ![...NAMES, "안.txt"].includes(e.name)).length
    fs.rmSync(at("spot-out"), { recursive: true, force: true })
    fs.rmSync(archive)
  }
  assert.ok(renamed <= 4, `${renamed} files came back under a damaged name`)
})

test("a download that stopped inside a ZIP within the ZIP: its files are not taken for the outer ones", async () => {
  const pad = crypto.randomBytes(20000)
  const inner = oldZip([["읽어보기.txt", "안쪽"], ["안쪽만.bin", pad]])
  const outer = oldZip([["읽어보기.txt", "바깥쪽"], ["속.zip", inner], ["끝.bin", pad]])
  const texts = async (name, zip) => {
    fs.writeFileSync(at(name), zip)
    const { archive, saved, lost, complete } = await engine.repair({ archive: at(name) })
    const names = (await engine.openArchive(archive)).entries.map((e) => e.path).sort()
    return { names, saved, lost, complete, text: (await engine.readItem({ archive, item: "읽어보기.txt" })).toString() }
  }
  const inside = outer.indexOf(inner)
  // Within the inner ZIP, with its first file whole.
  assert.deepEqual(await texts("in-in.zip", outer.subarray(0, inside + 400)), { names: ["읽어보기.txt"], saved: 1, lost: ["속.zip"], complete: false, text: "바깥쪽" })
  // Right after the inner ZIP, whose list of files is then the only one there is.
  assert.deepEqual(await texts("in-after.zip", outer.subarray(0, inside + inner.length + 100)), { names: ["속.zip", "읽어보기.txt"].sort(), saved: 2, lost: ["끝.bin"], complete: false, text: "바깥쪽" })
  // The inner ZIP comes first and is broken in the middle, with bytes missing.
  const first = oldZip([["속.zip", inner], ["읽어보기.txt", "바깥쪽"]])
  const from = first.indexOf(inner) + 5000
  assert.deepEqual(await texts("in-gap.zip", Buffer.concat([first.subarray(0, from), first.subarray(from + 3000)])), { names: ["읽어보기.txt"], saved: 1, lost: ["속.zip"], complete: true, text: "바깥쪽" })
})

test("damaged numbers that point past the end do not stop the repair", async () => {
  const zip = oldZip([["하나.txt", "one"], ["둘.txt", "two"], ["셋.txt", "three"]])
  const second = zip.indexOf("PK\x01\x02", zip.indexOf("PK\x01\x02") + 4)
  for (const value of [0x7fffffff, zip.length, 0xfffffffe]) {
    zip.writeUInt32LE(value, second + 42)
    zip.fill(0, zip.indexOf("PK\x03\x04", 10) + 4, zip.indexOf("PK\x03\x04", 10) + 26)
    fs.writeFileSync(at("past.zip"), zip)
    const { saved, lost } = await engine.repair({ archive: at("past.zip") })
    assert.deepEqual([saved, lost], [2, ["둘.txt"]])
  }
})

test("without the list at the end it is said that more may be missing", async () => {
  const zip = oldZip(Array.from({ length: 50 }, (_, i) => [`${i}.txt`, `파일 ${i}`]))
  fs.writeFileSync(at("fifty.zip"), zip.subarray(0, 120))
  const cut = await engine.repair({ archive: at("fifty.zip") })
  assert.equal(cut.complete, false)
  assert.ok(cut.saved < 5)
  // In the contents of the first one.
  zip[37] ^= 1
  fs.writeFileSync(at("fifty2.zip"), zip)
  const { saved, lost, complete } = await engine.repair({ archive: at("fifty2.zip") })
  assert.deepEqual([saved, lost.length, complete], [49, 1, true])
})

test("a damaged size without the list at the end costs only that file", async () => {
  const zip = oldZip(Array.from({ length: 50 }, (_, i) => [`${i}.txt`, `파일 ${i}`]))
  const list = zip.indexOf("PK\x01\x02")
  const second = zip.indexOf("PK\x03\x04", 10)
  zip[second + 21] ^= 0x40
  fs.writeFileSync(at("size.zip"), zip.subarray(0, list))
  const { saved, lost, complete } = await engine.repair({ archive: at("size.zip") })
  assert.deepEqual([saved, lost, complete], [49, ["1.txt"], false])
})

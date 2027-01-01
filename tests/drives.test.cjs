// USB drives, a full disk and network folders. Needs drives made for it (see .github/workflows/test.yml), otherwise skipped.
// DOTORI_FAT: FAT32 with more than 9 GB. DOTORI_EXFAT: exFAT. DOTORI_SMALL: NTFS of about 130 MB. DOTORI_NET: a shared folder.
const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const engine = require("../electron/engine.cjs")

const { DOTORI_FAT: FAT, DOTORI_EXFAT: EXFAT, DOTORI_SMALL: SMALL, DOTORI_NET: NET } = process.env
const MB = 1024 * 1024
const MARK = "[ZoneTransfer]\r\nZoneId=3\r\n"
let home
const at = (...p) => path.join(home, ...p)
const tree = (dir) => fs.readdirSync(dir, { recursive: true }).sort()
const fails = async (job) => job.then(() => assert.fail("should have failed"), (e) => e)

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "dotori-drives-"))
  fs.writeFileSync(at("메모.txt"), "memo")
  fs.writeFileSync(at("큰 것.bin"), crypto.randomBytes(20 * MB))
  await engine.add({ archive: at("둘.zip"), files: [at("메모.txt"), at("큰 것.bin")], format: "zip", level: 0 })
  await engine.add({ archive: at("둘.7z"), files: [at("메모.txt"), at("큰 것.bin")], format: "7z", level: 0 })
})
after(() => fs.rmSync(home, { recursive: true, force: true }))

for (const [name, drive] of [["FAT32", FAT], ["exFAT", EXFAT], ["a network folder", NET]])
  test(`${name}: a downloaded archive is unpacked there, and its changes are kept`, { skip: !drive }, async () => {
    const dir = fs.mkdtempSync(path.join(drive, "받은 것 "))
    try {
      fs.copyFileSync(at("둘.zip"), at("웹.zip"))
      fs.writeFileSync(`${at("웹.zip")}:Zone.Identifier`, MARK)
      for (const overwrite of ["rename", "overwrite", "skip"]) {
        await engine.extract({ archive: at("웹.zip"), dest: path.join(dir, overwrite), overwrite })
        await engine.extract({ archive: at("웹.zip"), items: ["메모.txt"], dest: path.join(dir, overwrite), overwrite })
        assert.equal(fs.readFileSync(path.join(dir, overwrite, "메모.txt"), "utf8"), "memo")
        assert.ok(fs.readFileSync(path.join(dir, overwrite, "큰 것.bin")).equals(fs.readFileSync(at("큰 것.bin"))))
      }
      const archive = path.join(dir, "안.zip")
      fs.copyFileSync(at("웹.zip"), archive)
      await engine.replaceItem({ archive, item: "메모.txt", file: at("메모.txt"), format: "zip" })
      await engine.rename({ archive, item: "메모.txt", name: "새 이름.txt" })
      await engine.remove({ archive, items: ["큰 것.bin"] })
      assert.deepEqual((await engine.openArchive(archive)).entries.map((e) => e.path), ["새 이름.txt"])
      // Seen from Explorer, a moved file must not exist twice.
      await engine.transferFiles({ files: [archive], dest: at("옮김"), move: true })
      assert.ok(!fs.existsSync(archive) && fs.existsSync(at("옮김", "안.zip")))
      assert.ok(!tree(dir).some((n) => /\.tmp|\.dotori-/.test(n)), tree(dir).join("\n"))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(at("옮김"), { recursive: true, force: true })
    }
  })

test("FAT32: a file of more than 4 GB is refused with the reason, and nothing half done stays", { skip: !FAT, timeout: 600000 }, async () => {
  const big = at("영화.bin")
  fs.closeSync(fs.openSync(big, "w"))
  require("node:child_process").execFileSync("fsutil", ["sparse", "setflag", big])
  fs.truncateSync(big, 4200 * MB)
  const dir = fs.mkdtempSync(path.join(FAT, "큰 것 "))
  try {
    await engine.add({ archive: at("영화.zip"), files: [big, at("메모.txt")], format: "zip", level: 1 })
    for (const overwrite of ["rename", "overwrite"]) {
      const e = await fails(engine.extract({ archive: at("영화.zip"), dest: dir, overwrite }))
      assert.equal(e.code, "FILE_TOO_BIG", `${overwrite}: ${e.code} ${e.message}`)
      assert.ok(!tree(dir).includes("영화.bin"), `${overwrite}: ${tree(dir)}`)
    }
    const copy = await fails(engine.transferFiles({ files: [big], dest: dir }))
    assert.equal(copy.code, "FILE_TOO_BIG", `copy: ${copy.code} ${copy.message}`)
    assert.ok(!tree(dir).includes("영화.bin"))
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir)
    const pack = await fails(engine.add({ archive: path.join(dir, "영화.zip"), files: [big], format: "zip", level: 0, create: true }))
    assert.equal(pack.code, "FILE_TOO_BIG", `pack: ${pack.code} ${pack.message}`)
    assert.deepEqual(tree(dir), [])
    // In parts it fits.
    await engine.add({ archive: path.join(dir, "영화.zip"), files: [big], format: "zip", level: 0, volume: "2000m", create: true })
    assert.equal(tree(dir).length, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(big, { force: true })
  }
})

test("a full disk: every job says so, keeps what was there and leaves nothing half done", { skip: !SMALL }, async () => {
  const dir = fs.mkdtempSync(path.join(SMALL, "꽉 참 "))
  const filler = path.join(SMALL, "filler.bin")
  const fill = (left) => {
    fs.rmSync(filler, { force: true })
    const { bavail, bsize } = fs.statfsSync(SMALL)
    fs.writeFileSync(filler, Buffer.alloc(Math.max(0, bavail * bsize - left)))
  }
  try {
    const archive = path.join(dir, "안.zip")
    fs.copyFileSync(at("둘.zip"), archive)
    const original = fs.readFileSync(archive)
    fill(8 * MB)
    const names = tree(dir)
    const jobs = {
      "extract zip": () => engine.extract({ archive: at("둘.zip"), dest: path.join(dir, "풀기") }),
      "extract 7z": () => engine.extract({ archive: at("둘.7z"), dest: path.join(dir, "풀기") }),
      "extract, overwrite": () => engine.extract({ archive: at("둘.zip"), dest: path.join(dir, "풀기"), overwrite: "overwrite" }),
      "extract a part": () => engine.extract({ archive: at("둘.zip"), items: ["큰 것.bin"], dest: path.join(dir, "풀기") }),
      "new zip": () => engine.add({ archive: path.join(dir, "새.zip"), files: [at("큰 것.bin")], format: "zip", create: true }),
      "new 7z": () => engine.add({ archive: path.join(dir, "새.7z"), files: [at("큰 것.bin")], format: "7z", create: true }),
      "new in parts": () => engine.add({ archive: path.join(dir, "새.zip"), files: [at("큰 것.bin")], format: "zip", volume: "3m", create: true }),
      "new tar.gz": () => engine.add({ archive: path.join(dir, "새.tar.gz"), files: [at("큰 것.bin"), at("메모.txt")], format: "gzip", create: true }),
      "add": () => engine.add({ archive, files: [at("큰 것.bin")], format: "zip", replace: true }),
      "rename inside": () => engine.rename({ archive, item: "메모.txt", name: "다른 이름.txt" }),
      "delete inside": () => engine.remove({ archive, items: ["메모.txt"] }),
      "save a changed file": () => engine.replaceItem({ archive, item: "메모.txt", file: at("메모.txt"), format: "zip" }),
      "repair": () => engine.repair({ archive }),
      "copy": () => engine.transferFiles({ files: [at("큰 것.bin")], dest: dir }),
      "move": () => engine.transferFiles({ files: [at("둘.7z")], dest: dir, move: true }),
    }
    const wrong = []
    for (const [name, job] of Object.entries(jobs)) {
      const e = await job().then(() => null, (e) => e)
      if (e?.code !== "NO_SPACE") wrong.push(`${name}: ${e ? `${e.code} ${e.message} exit=${e.exit} ${e.output ?? ""}` : "no error"}`)
      const left = tree(dir).filter((n) => !names.includes(n))
      if (left.length) wrong.push(`${name}: left ${left.map((n) => `${n} (${fs.statSync(path.join(dir, n)).size})`).join(", ")}`)
      for (const n of left) fs.rmSync(path.join(dir, n), { recursive: true, force: true })
      if (!fs.existsSync(archive) || !fs.readFileSync(archive).equals(original)) {
        wrong.push(`${name}: the archive is not what it was`)
        fs.writeFileSync(archive, original)
      }
    }
    assert.ok(fs.existsSync(at("둘.7z")), "the file that could not be moved is gone")
    assert.deepEqual(wrong, [])
  } finally {
    fs.rmSync(filler, { force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const { test, after } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const engine = require("../electron/engine.cjs")
const passwordStore = require("../electron/passwords.cjs")

const root = fs.mkdtempSync(path.join(process.env.DOTORI_TEST_DIR || os.tmpdir(), "dotori-pw-"))
const at = (name) => path.join(root, name)
after(() => fs.rmSync(root, { recursive: true, force: true }))
const box = { lock: (text) => Buffer.from(text).map((b) => b ^ 0x5a), unlock: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString() }

test("keeps passwords between starts, without repeats, and never lists them", async () => {
  const store = passwordStore(at("p.dat"), box)
  assert.deepEqual(await store.names(), [])
  await Promise.all([store.add("회사", "secret-1"), store.add("집", "비밀 2"), store.add("또 회사", "secret-1"), store.add("빈 것", "")])
  const again = passwordStore(at("p.dat"), box)
  const names = await again.names()
  assert.deepEqual(names.map((n) => n.name).sort(), ["집", "회사"])
  assert.ok(names.every((n) => Object.keys(n).join() === "id,name"))
  assert.equal(await again.reveal(names.find((n) => n.name === "집").id), "비밀 2")
  assert.ok(!fs.readFileSync(at("p.dat")).includes("secret-1"))
  await again.remove(names[0].id)
  assert.equal((await passwordStore(at("p.dat"), box).names()).length, 1)
  assert.deepEqual(fs.readdirSync(root), ["p.dat"])
})

test("a list that cannot be read is an error and is not overwritten", async () => {
  fs.writeFileSync(at("bad.dat"), "garbage")
  const store = passwordStore(at("bad.dat"), box)
  await assert.rejects(store.names())
  await assert.rejects(store.add("a", "b"))
  assert.equal(fs.readFileSync(at("bad.dat"), "utf8"), "garbage")
})

test("a saved password opens the user's own archives without asking", async () => {
  fs.writeFileSync(at("a.txt"), "text ".repeat(50))
  for (const [format, encryptNames] of [["7z", true], ["7z", false], ["zip", false]]) {
    const archive = at(`${format}-${encryptNames}.${format}`)
    await engine.add({ archive, files: [at("a.txt")], format, password: "right", encryptNames })
    assert.equal(await engine.matchPassword({ archive, passwords: ["other", "right"] }), "right")
    assert.equal(await engine.matchPassword({ archive, passwords: ["other"] }), null)
  }
})

test("saved Korean passwords do not get in the way of a ZIP's own one", async () => {
  const archive = at("order.zip")
  await engine.add({ archive, files: [at("a.txt")], format: "zip", password: "right" })
  assert.equal(await engine.matchPassword({ archive, passwords: ["한글 암호", "wrong", "right"] }), "right")
  assert.equal(await engine.matchPassword({ archive, passwords: ["한글 암호"] }), null)
})

// The real window in a shared folder (DOTORI_NET), with the real recycle bin of Windows. Skipped without that folder.
const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { _electron } = require("playwright-core")
const engine = require("../electron/engine.cjs")

const NET = process.env.DOTORI_NET
const skip = !NET
let app, page, root, profile
const at = (...p) => path.join(root, ...p)
const row = (name) => page.locator("tr[data-row]").filter({ hasText: name })
const goTo = async (target) => {
  await page.getByTitle(/^([A-Z]:\\|\\\\|내 PC)/).first().click({ position: { x: 5, y: 5 } })
  await page.getByLabel("경로", { exact: true }).fill(target)
  await page.keyboard.press("Enter")
}

before(async () => {
  if (skip) return
  root = fs.mkdtempSync(path.join(NET, "창 "))
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "dotori-profile-"))
  fs.mkdirSync(at("문서", "회의"), { recursive: true })
  fs.writeFileSync(at("문서", "회의", "메모.txt"), "memo")
  fs.writeFileSync(at("지울 것.txt"), "x")
  await engine.add({ archive: at("문서", "회의", "묶음.zip"), files: [at("문서", "회의", "메모.txt")], format: "zip" })
  app = await _electron.launch({ args: [path.join(__dirname, ".."), `--user-data-dir=${profile}`, "--inactive", at("문서", "회의", "묶음.zip")] })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
})
after(async () => {
  await app?.close()
  for (const dir of [root, profile]) if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test("every step of the path leads to its folder, up to the top of the shared folder", { skip }, async () => {
  await row("메모.txt").waitFor()
  const path1 = page.getByRole("navigation").first()
  await path1.getByText("회의", { exact: true }).click()
  await row("묶음.zip").waitFor()
  await path1.getByText("문서", { exact: true }).click()
  await row("회의").waitFor()
  await page.getByRole("button", { name: "위로", exact: true }).click()
  await row("지울 것.txt").waitFor()
  await path1.getByText(NET, { exact: true }).click()
  await row(path.basename(root)).waitFor()
  await page.getByRole("button", { name: "위로", exact: true }).click()
  await row("C:").waitFor()
})

test("there is no recycle bin: nothing is deleted without saying so", { skip }, async () => {
  await goTo(root)
  await row("지울 것.txt").click()
  await page.keyboard.press("Delete")
  await page.getByRole("alertdialog").getByRole("button", { name: "휴지통으로 이동" }).click()
  const said = await page.locator("[data-sonner-toast]").first().innerText()
  assert.deepEqual([said.includes("휴지통이 없"), fs.existsSync(at("지울 것.txt"))], [true, true], said)
})

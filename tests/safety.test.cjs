// Things that must never cost the user a file or a job, tried in the real app window.
const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawn } = require("node:child_process")
const { _electron } = require("playwright-core")
const engine = require("../electron/engine.cjs")
const oldZip = require("./old-zip.cjs")

const SHOTS = process.env.SHOTS
const APP = path.join(__dirname, "..")
const root = fs.mkdtempSync(path.join(process.env.DOTORI_TEST_DIR || os.tmpdir(), "dotori-safe-"))
const profiles = fs.mkdtempSync(path.join(os.tmpdir(), "dotori-profile-"))
const at = (...p) => path.join(root, ...p)
// The app keeps its own data on this PC, wherever the files are.
const own = (...p) => path.join(profiles, ...p)
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  return file
}
let app, page

const shot = async (name) => {
  if (!SHOTS) return
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}
const launch = async (profile, ...args) => {
  const opened = await _electron.launch({ args: [APP, `--user-data-dir=${own(profile)}`, "--inactive", ...args] })
  const first = await opened.firstWindow()
  first.setDefaultTimeout(8000)
  return [opened, first]
}
// Starts the app the way Explorer does and waits until that process has ended.
const start = (profile, ...args) =>
  new Promise((resolve, reject) => {
    const child = spawn(require("electron"), [APP, `--user-data-dir=${own(profile)}`, "--inactive", ...args])
    const timer = setTimeout(() => (child.kill(), reject(new Error(`still running: ${args}`))), 20000)
    child.on("exit", () => (clearTimeout(timer), resolve()))
  })
const row = (name) => page.locator("tr[data-row]").filter({ hasText: name })
const tool = (name) => page.getByRole("toolbar").getByRole("button", { name, exact: true })
const dialog = () => page.getByRole("dialog")
const alert = () => page.getByRole("alertdialog")
const message = (text) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first()
const goTo = async (target) => {
  await page.getByTitle(/^([A-Z]:\\|\\\\|내 PC)/).first().click({ position: { x: 5, y: 5 } })
  await page.getByLabel("경로", { exact: true }).fill(target)
  await page.keyboard.press("Enter")
}
const focus = () => app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0].emit("focus"))
const opened = async () => (await app.evaluate(() => globalThis.calls)).at(-1)

before(async () => {
  put(at("메모.txt"), "first")
  await engine.add({ archive: at("여럿", "가.zip"), files: [at("메모.txt")], format: "zip" })
  await engine.add({ archive: at("여럿", "다.zip"), files: [at("메모.txt")], format: "zip" })
  await engine.add({ archive: at("여럿", "라.7z"), files: [at("메모.txt")], format: "7z", password: "pw", encryptNames: true })
  await engine.add({ archive: at("여럿", "마.zip"), files: [at("메모.txt")], format: "zip" })
  const broken = fs.readFileSync(at("여럿", "가.zip"))
  broken.fill(0, 0, 60)
  put(at("여럿", "나.zip"), broken.subarray(0, 90))
  await engine.add({ archive: at("나눔", "묶음.7z"), files: [at("메모.txt"), put(at("큰.bin"), crypto.randomBytes(300 * 1024))], format: "7z", volume: "100k" })
  ;[app, page] = await launch("profile", at("나눔", "묶음.7z.001"))
  await app.evaluate(({ shell }) => {
    globalThis.calls = []
    shell.openPath = async (p) => (globalThis.calls.push(p), "")
    shell.trashItem = async () => {}
  })
})
after(async () => {
  await app?.close().catch(() => {})
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(profiles, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test("changes to a file from an archive that cannot be written are saved somewhere else", async () => {
  await row("메모.txt").dblclick()
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'))
  await assert.doesNotReject(async () => {
    while (!(await opened())) await page.waitForTimeout(50)
  })
  const copy = await opened()
  assert.equal(fs.readFileSync(copy, "utf8"), "first")
  fs.writeFileSync(copy, "changed by the user")
  // Closing the window would delete the copy.
  await app.evaluate(({ BrowserWindow, dialog }) => {
    globalThis.asked = []
    dialog.showSaveDialog = async (_win, o) => (globalThis.asked.push(o.defaultPath), { canceled: true, filePath: "" })
    BrowserWindow.getAllWindows()[0].close()
  })
  await alert().getByText(/다시 넣을 수 없어서/).waitFor()
  await shot("30-save-elsewhere")
  await alert().getByRole("button", { name: "저장할 곳 고르기" }).click()
  // Nothing was chosen, so the changes are still there and the question comes back.
  await message("취소했습니다").waitFor()
  await alert().getByText(/다시 넣을 수 없어서/).waitFor()
  assert.deepEqual(await app.evaluate(() => globalThis.asked), [at("나눔", "메모.txt")])
  await app.evaluate(({ dialog }, target) => void (dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })), at("저장본.txt"))
  await alert().getByRole("button", { name: "저장할 곳 고르기" }).click()
  await message("바뀐 파일을 저장했습니다").waitFor()
  assert.equal(fs.readFileSync(at("저장본.txt"), "utf8"), "changed by the user")
  await focus()
  await page.waitForTimeout(300)
  assert.equal(await alert().count(), 0)
})

test("when the archive is gone, changes can still be saved", async () => {
  await engine.add({ archive: at("곧 없어짐.zip"), files: [at("메모.txt")], format: "zip" })
  await goTo(at("곧 없어짐.zip"))
  await page.getByRole("heading", { name: "곧 없어짐.zip" }).waitFor()
  const before = await opened()
  await row("메모.txt").dblclick()
  while ((await opened()) === before) await page.waitForTimeout(50)
  fs.writeFileSync(await opened(), "kept")
  fs.rmSync(at("곧 없어짐.zip"))
  await focus()
  await alert().getByRole("button", { name: "저장", exact: true }).click()
  await message("원래 압축 파일을 찾을 수 없습니다").waitFor()
  await app.evaluate(({ dialog }, target) => void (dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })), at("저장본2.txt"))
  await alert().getByRole("button", { name: "저장할 곳 고르기" }).click()
  await message("바뀐 파일을 저장했습니다").waitFor()
  assert.equal(fs.readFileSync(at("저장본2.txt"), "utf8"), "kept")
})

test("files that would run on opening are refused", async () => {
  put(at("위험.zip"), oldZip([["관리.msc", "x"], ["설치.application", "x"], ["스크립트.py", "x"], ["../위로.exe", "x"]]))
  await goTo(at("위험.zip"))
  const before = await opened()
  for (const n of ["관리.msc", "설치.application", "스크립트.py"]) {
    await row(n).dblclick()
    await message("실행 파일은 바로 열 수 없습니다").waitFor()
  }
  assert.equal(await opened(), before)
})

test("adding a file that is already in the archive asks first", async () => {
  await engine.add({ archive: at("추가.zip"), files: [at("메모.txt")], format: "zip" })
  const text = async () => (await engine.readItem({ archive: at("추가.zip"), item: "메모.txt" })).toString()
  const added = put(at("새것", "메모.txt"), "second")
  await app.evaluate(({ dialog }, file) => void (dialog.showOpenDialog = async () => ({ filePaths: [file] })), added)
  await goTo(at("추가.zip"))
  await page.getByRole("heading", { name: "추가.zip" }).waitFor()
  await tool("파일 추가").click()
  await alert().getByText(/메모\.txt/).waitFor()
  await shot("31-replace")
  await alert().getByRole("button", { name: "취소" }).click()
  await alert().waitFor({ state: "hidden" })
  assert.equal(await text(), "first")
  await tool("파일 추가").click()
  await alert().getByRole("button", { name: "바꾸기" }).click()
  await message("파일 1개를 추가했습니다").waitFor()
  assert.equal(await text(), "second")
})

test("several archives: a damaged and a locked one do not stop the others, and are named", async () => {
  await goTo(at("여럿"))
  await row("마.zip").waitFor()
  await page.locator("tr[data-row]").first().click()
  await page.keyboard.press("Control+a")
  await tool("압축 풀기").click()
  await dialog().getByLabel("저장할 위치").fill(at("여럿 풀기"))
  await dialog().getByRole("button", { name: "압축 풀기", exact: true }).click()
  await dialog().getByLabel("암호", { exact: true }).waitFor()
  await dialog().getByRole("button", { name: "취소", exact: true }).click()
  const toast = message("압축 파일 5개 중 2개를 풀지 못했습니다")
  await toast.waitFor()
  await shot("32-some-failed")
  assert.match(await toast.innerText(), /나\.zip: .+\n+라\.7z: 암호를 입력하지 않았습니다/)
  assert.deepEqual(fs.readdirSync(at("여럿 풀기")).sort(), ["메모.txt", "메모_1.txt", "메모_2.txt"])
  await tool("테스트").click()
  await dialog().getByLabel("암호", { exact: true }).fill("pw")
  await dialog().getByRole("button", { name: "확인", exact: true }).click()
  await message("압축 파일 5개 중 1개에 문제가 있습니다").waitFor()
})

test("a format that forgets the name keeps the ending of the file in the name of the archive", async () => {
  await goTo(at("새것"))
  await row("메모.txt").click()
  await tool("압축하기").click()
  await page.getByLabel("형식", { exact: true }).click()
  await page.getByRole("option", { name: /XZ/ }).click()
  await dialog().getByText(".txt.xz", { exact: true }).waitFor()
  await dialog().getByRole("button", { name: "압축하기", exact: true }).click()
  await message("압축했습니다").waitFor()
  await engine.extract({ archive: at("새것", "메모.txt.xz"), dest: at("xz") })
  assert.deepEqual(fs.readdirSync(at("xz")), ["메모.txt"])
})

test("a cut-off ZIP: the repair says that more may be missing", async () => {
  const zip = oldZip(Array.from({ length: 30 }, (_, i) => [`${i}.txt`, `파일 ${i}`]))
  put(at("잘림", "받다 만 것.zip"), zip.subarray(0, 120))
  await goTo(at("잘림"))
  await row("받다 만 것.zip").click()
  await page.getByRole("button", { name: "더 보기" }).click()
  await page.getByRole("menuitem", { name: "손상된 ZIP 복구" }).click()
  await dialog().getByText("여기에 나오지 않는 파일이 더 있었을 수 있습니다.", { exact: false }).waitFor()
  assert.equal(await dialog().getByText("모든 파일을 살렸습니다").count(), 0)
  await shot("33-repaired-partly")
  await dialog().getByRole("button", { name: "닫기" }).first().click()
})

test("Explorer menu: the parts of a split archive are unpacked once", async () => {
  await start("menu", "--extract-here", at("여럿", "가.zip"))
  await Promise.all(["001", "002", "003"].map((n) => start("menu", "--extract-folder", at("나눔", `묶음.7z.${n}`))))
  assert.deepEqual(fs.readdirSync(at("나눔")).filter((n) => !n.includes(".7z")), ["묶음"])
  assert.deepEqual(fs.readdirSync(at("나눔", "묶음")).sort(), ["메모.txt", "큰.bin"].sort())
})

test("Explorer menu: the same command again is done again, also for a split archive", async () => {
  const folders = () => fs.readdirSync(at("나눔")).filter((n) => !n.includes(".7z") && !n.startsWith(".dotori-")).length
  const before = folders()
  for (const more of [1, 2]) {
    await start("profile", "--extract-folder", at("나눔", "묶음.7z.001"))
    for (let i = 0; i < 100 && folders() < before + more; i++) await page.waitForTimeout(50)
    assert.equal(folders(), before + more)
    await dialog().waitFor({ state: "hidden" })
  }
})

test("Explorer menu: a second command during a long one is done too, and then the app goes", async () => {
  for (const n of ["하나", "둘"]) await engine.add({ archive: at("차례", `${n}.zip`), files: [put(at(`${n}.bin`), crypto.randomBytes(150e6)), at("메모.txt")], format: "zip", level: 1 })
  const first = start("menu", "--patience=1", "--extract-folder", at("차례", "하나.zip"))
  // The window has taken over by the time the second one comes.
  while (!fs.readdirSync(at("차례")).some((n) => n === "하나" || n.startsWith(".dotori-"))) await new Promise((r) => setTimeout(r, 20))
  await Promise.all([first, start("menu", "--extract-folder", at("차례", "둘.zip"))])
  for (const n of ["하나", "둘"]) assert.equal(fs.statSync(at("차례", n, `${n}.bin`)).size, 150e6, n)
})

test("closing the window in the middle of a job asks, and stopping leaves nothing half done", async () => {
  put(at("닫기", "큰 파일.bin"), crypto.randomBytes(120e6))
  await goTo(at("닫기"))
  await row("큰 파일.bin").click()
  await tool("압축하기").click()
  await dialog().getByRole("button", { name: "압축하기", exact: true }).click()
  await dialog().getByText(/만드는 중/).waitFor()
  const close = (response) =>
    app.evaluate(({ BrowserWindow, dialog }, response) => {
      globalThis.boxes ??= 0
      dialog.showMessageBox = async () => (globalThis.boxes++, { response })
      BrowserWindow.getAllWindows()[0].close()
    }, response)
  await close(0)
  await page.waitForTimeout(200)
  assert.equal(await app.evaluate(() => globalThis.boxes), 1)
  await dialog().getByText(/만드는 중/).waitFor()
  const gone = app.waitForEvent("close")
  await close(1)
  await gone
  app = null
  assert.deepEqual(fs.readdirSync(at("닫기")), ["큰 파일.bin"])
})

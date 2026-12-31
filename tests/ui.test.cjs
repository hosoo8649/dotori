// Drives the real app window. Works only on files in a temporary folder.
const { test, before, after } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { _electron } = require("playwright-core")
const { spawn } = require("node:child_process")
const engine = require("../electron/engine.cjs")
const oldZip = require("./old-zip.cjs")

const SHOTS = process.env.SHOTS
const root = fs.mkdtempSync(path.join(os.tmpdir(), "dotori-ui-"))
const at = (...p) => path.join(root, ...p)
const problems = []
let app, page

const shot = async (name) => {
  if (!SHOTS) return
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}
const row = (name) => page.locator("tr[data-row]").filter({ hasText: name })
const button = (name) => page.getByRole("button", { name, exact: true })
const tool = (name) => page.getByRole("toolbar").getByRole("button", { name, exact: true })
const dialog = () => page.getByRole("dialog")
const toast = (text) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first().waitFor({ timeout: 8000 })
const goTo = async (target) => {
  await page.getByTitle(/^([A-Z]:\\|내 PC)/).first().click({ position: { x: 5, y: 5 } })
  await page.getByLabel("경로", { exact: true }).fill(target)
  await page.keyboard.press("Enter")
}
const option = async (label, name) => {
  await page.getByLabel(label).click()
  await page.getByRole("option", { name }).click()
}

before(async () => {
  const dir = at("원본", "새 폴더")
  fs.mkdirSync(path.join(dir, "2026"), { recursive: true })
  const make = (name, kb) => fs.writeFileSync(path.join(dir, name), Buffer.concat([crypto.randomBytes(kb * 700), Buffer.alloc(kb * 324)]))
  make("A사 도입 사례.pdf", 2400)
  make("B사 구축 사례.pdf", 1800)
  // A real picture with extra bytes after its end, which image readers ignore.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFUlEQVR4nGP43y0ER37KEnDEMLQkAMN9RKGBba1tAAAAAElFTkSuQmCC", "base64")
  fs.writeFileSync(path.join(dir, "표지 이미지.png"), Buffer.concat([png, crypto.randomBytes(300000)]))
  make("고객 목록.xlsx", 85)
  fs.writeFileSync(path.join(dir, "안내.txt"), "안내문입니다.\n".repeat(400))
  fs.writeFileSync(path.join(dir, "2026", "C사 인터뷰.docx"), crypto.randomBytes(90000))
  await engine.add({ archive: at("고객사례 pdf.zip"), files: [dir], format: "zip" })
  await engine.add({ archive: at("잠김.7z"), files: [path.join(dir, "안내.txt")], format: "7z", password: "pw", encryptNames: true })
  fs.mkdirSync(at("profile"))
  fs.writeFileSync(at("profile", "window.json"), JSON.stringify({ x: 60, y: 50, width: 1100, height: 720, maximized: false }))
  app = await _electron.launch({ colorScheme: null, args: [path.join(__dirname, ".."), `--user-data-dir=${at("profile")}`, "--inactive", at("고객사례 pdf.zip")] })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()))
  page.on("pageerror", (e) => problems.push(e.message))
  await app.evaluate(({ shell }) => {
    globalThis.calls = []
    shell.openPath = async (p) => (globalThis.calls.push(["open", p]), "")
    shell.trashItem = async (p) => void globalThis.calls.push(["trash", p])
  })
})
after(async () => {
  await app?.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("opens the archive given on start and browses into it", async () => {
  await row("새 폴더").waitFor()
  await shot("1-archive")
  await row("새 폴더").dblclick()
  await row("A사 도입 사례.pdf").waitFor()
  assert.equal(await page.locator("tr[data-row]").count(), 6)
  await row("A사 도입 사례.pdf").click()
  await row("고객 목록.xlsx").click({ modifiers: ["Control"] })
  assert.match(await page.getByRole("status").first().innerText(), /6개 중 2개 선택/)
  await shot("2-folder")
})

test("comes back at the size and place it was closed", async () => {
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds())
  assert.deepEqual(bounds, { x: 60, y: 50, width: 1100, height: 720 })
})

test("extracts only the selection", async () => {
  await tool("압축 풀기").click()
  await dialog().getByLabel("저장할 위치").fill(at("선택 풀기"))
  await shot("3-extract")
  await dialog().getByRole("button", { name: "압축 풀기", exact: true }).click()
  await toast("압축을 풀었습니다")
  assert.deepEqual(fs.readdirSync(at("선택 풀기")).sort(), ["A사 도입 사례.pdf", "고객 목록.xlsx"])
})

test("renames, adds and deletes inside the archive", async () => {
  await row("안내.txt").click()
  await page.keyboard.press("F2")
  await dialog().getByLabel("이름").fill("읽어보기.txt")
  await button("바꾸기").click()
  await row("읽어보기.txt").waitFor()
  fs.writeFileSync(at("추가.txt"), "added")
  await app.evaluate(({ dialog }, file) => void (dialog.showOpenDialog = async () => ({ filePaths: [file] })), at("추가.txt"))
  await tool("파일 추가").click()
  await toast("파일 1개를 추가했습니다")
  await row("읽어보기.txt").click()
  await page.keyboard.press("Delete")
  await page.getByRole("alertdialog").getByRole("button", { name: "삭제" }).click()
  await toast("삭제했습니다")
  const paths = (await engine.openArchive(at("고객사례 pdf.zip"))).entries.map((e) => e.path)
  assert.ok(paths.includes("추가.txt"))
  assert.ok(!paths.some((p) => /안내|읽어보기/.test(p)))
})

test("opens a file from the archive and shows properties", async () => {
  await row("고객 목록.xlsx").dblclick()
  await page.waitForTimeout(600)
  const calls = await app.evaluate(() => globalThis.calls)
  assert.ok(calls.some(([kind, p]) => kind === "open" && p.endsWith("고객 목록.xlsx")), JSON.stringify(calls))
  await row("A사 도입 사례.pdf").click()
  await tool("속성").click()
  await dialog().getByText("CRC32").waitFor()
  await shot("4-properties")
  await page.keyboard.press("Escape")
})

test("asks to save a file that was changed after opening it from the archive", async () => {
  const [, file] = (await app.evaluate(() => globalThis.calls)).findLast(([k, p]) => k === "open" && p.endsWith("고객 목록.xlsx"))
  const focus = () => app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0].emit("focus"))
  await focus()
  await page.waitForTimeout(300)
  assert.equal(await page.getByRole("alertdialog").count(), 0)
  fs.writeFileSync(file, "first change")
  await focus()
  await page.getByRole("alertdialog").getByRole("button", { name: "저장 안 함" }).click()
  await focus()
  await page.waitForTimeout(300)
  assert.equal(await page.getByRole("alertdialog").count(), 0)
  fs.writeFileSync(file, "second change!")
  // Closing the window must ask first, because the copy is deleted with the app.
  await app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0].close())
  await page.getByRole("alertdialog").waitFor()
  await shot("12-save-back")
  await app.evaluate(({ BrowserWindow }) => void (BrowserWindow.getAllWindows()[0].close = () => globalThis.calls.push(["close"])))
  await page.getByRole("alertdialog").getByRole("button", { name: "저장", exact: true }).click()
  await toast("압축 파일에 저장했습니다")
  assert.equal((await engine.readItem({ archive: at("고객사례 pdf.zip"), item: "새 폴더\\고객 목록.xlsx", limit: 1000 })).toString(), "second change!")
  await page.waitForTimeout(100)
  assert.ok((await app.evaluate(() => globalThis.calls)).some(([k]) => k === "close"))
  await app.evaluate(({ BrowserWindow }) => void delete BrowserWindow.getAllWindows()[0].close)
})

test("previews pictures and text without extracting", async () => {
  await row("표지 이미지.png").click()
  await page.keyboard.press("Space")
  await page.waitForFunction(() => document.querySelector('[role="dialog"] img')?.naturalWidth === 8)
  // A large picture has to fit in its frame.
  await page.evaluate(async () => {
    const img = document.querySelector('[role="dialog"] img')
    const canvas = Object.assign(document.createElement("canvas"), { width: 3000, height: 4000 })
    canvas.getContext("2d").fillRect(0, 0, 3000, 4000)
    img.src = canvas.toDataURL()
    await img.decode()
  })
  const fits = await page.evaluate(() => {
    const img = document.querySelector('[role="dialog"] img')
    const [a, b] = [img.getBoundingClientRect(), img.parentElement.getBoundingClientRect()]
    return a.top >= b.top && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right && getComputedStyle(img).objectFit === "scale-down"
  })
  assert.ok(fits)
  await shot("13-preview")
  await page.keyboard.press("Space")
  await dialog().waitFor({ state: "hidden" })
  await goTo(at("원본", "새 폴더"))
  await row("표지 이미지.png").click({ button: "right" })
  await page.getByRole("menuitem", { name: "미리 보기" }).click()
  await dialog().getByText("2 / 2").waitFor()
  await page.keyboard.press("ArrowLeft")
  await dialog().getByText("안내문입니다.").waitFor()
  await page.keyboard.press("Escape")
  await dialog().waitFor({ state: "hidden" })
})

test("drags files out of the archive, but only while the button is held", async () => {
  await goTo(at("고객사례 pdf.zip"))
  await row("새 폴더").dblclick()
  await app.evaluate(({ BrowserWindow }) => void (BrowserWindow.getAllWindows()[0].webContents.startDrag = (d) => globalThis.calls.push(["drag", ...d.files])))
  const drags = async () => (await app.evaluate(() => globalThis.calls)).filter(([k]) => k === "drag")
  const from = await row("A사 도입 사례.pdf").boundingBox()
  const grab = async () => {
    await page.mouse.move(from.x + 200, from.y + 20)
    await page.mouse.down()
    await page.mouse.move(from.x + 260, from.y + 60, { steps: 6 })
  }
  // Let go at once, long before the file is ready.
  await page.evaluate(() => window.addEventListener("dragstart", () => window.dispatchEvent(new MouseEvent("mouseup")), { once: true }))
  await grab()
  await page.mouse.up()
  await toast("다시 끌어서 꺼내세요")
  assert.equal((await drags()).length, 0)
  await grab()
  for (let i = 0; i < 40 && !(await drags()).length; i++) await page.waitForTimeout(50)
  await page.mouse.up()
  const [[, file]] = await drags()
  assert.equal(path.basename(file), "A사 도입 사례.pdf")
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(at("원본", "새 폴더", "A사 도입 사례.pdf")))
})

test("repairs broken names of an old archive", async () => {
  fs.writeFileSync(at("일본 자료.zip"), oldZip([[oldZip.JAPANESE, "jp"]]))
  await goTo(at("일본 자료.zip"))
  await page.getByRole("heading", { name: "일본 자료.zip" }).waitFor()
  assert.equal(await row("日本.txt").count(), 0)
  await button("더 보기").click()
  await page.getByRole("menuitem", { name: "깨진 파일 이름 고치기" }).click()
  await page.getByRole("menuitemradio", { name: "일본어" }).click()
  await row("日本.txt").waitFor()
})

// What the Explorer menu does: the app is started again with a command and one file.
const start = (profile, ...args) => {
  const { ELECTRON_RUN_AS_NODE, ...env } = process.env
  const child = spawn(require("electron"), [path.join(__dirname, ".."), `--user-data-dir=${at(profile)}`, "--inactive", ...args], { env, stdio: "ignore" })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (child.kill(), reject(new Error("the app did not close by itself"))), 15000)
    child.on("exit", (code) => (clearTimeout(timer), resolve(code)))
  })
}

test("Explorer menu: extracts and closes by itself", async () => {
  fs.mkdirSync(at("메뉴"))
  await engine.add({ archive: at("메뉴", "둘.zip"), files: [at("추가.txt"), at("일본 자료.zip")], format: "zip" })
  await start("menu-profile", "--extract-here", at("메뉴", "둘.zip"))
  assert.deepEqual(fs.readdirSync(at("메뉴", "둘")).sort(), ["일본 자료.zip", "추가.txt"])
  await start("menu-profile", "--extract-folder", at("메뉴", "둘.zip"))
  assert.ok(fs.existsSync(at("메뉴", "둘_1", "추가.txt")))
})

test("Explorer menu: several files arrive as one task in the open window", async () => {
  await Promise.all([start("profile", "--pack", at("추가.txt")), start("profile", "--pack", at("일본 자료.zip"))])
  await dialog().getByText(/외 1개/).waitFor()
  await start("profile", "--pack", at("원본"))
  await dialog().getByText(/외 2개/).waitFor()
  await page.keyboard.press("Escape")
  await dialog().waitFor({ state: "hidden" })
})

test("asks for a password, rejects a wrong one, then opens", async () => {
  await goTo(at("잠김.7z"))
  await dialog().getByLabel("암호", { exact: true }).fill("nope")
  await button("확인").click()
  await page.getByRole("alert").waitFor()
  await shot("5-password")
  await dialog().getByLabel("암호", { exact: true }).fill("pw")
  await button("확인").click()
  await row("안내.txt").waitFor()
  await tool("테스트").click()
  await toast("오류가 없습니다")
})

test("compresses files from disk with a password", async () => {
  await goTo(at("원본"))
  await row("새 폴더").click()
  await tool("압축하기").click()
  await option("형식", /7Z/)
  await dialog().getByLabel("암호 (선택)").fill("secret")
  await dialog().getByLabel("파일 이름", { exact: true }).fill("결과")
  await shot("6-compress")
  await dialog().getByRole("button", { name: "압축하기", exact: true }).click()
  await row("결과.7z").waitFor()
  await assert.rejects(engine.openArchive(at("원본", "결과.7z")), (e) => e.code === "PASSWORD_REQUIRED")
  await row("새 폴더").click()
  await tool("압축하기").click()
  await option("형식", /7Z/)
  await dialog().getByLabel("파일 이름", { exact: true }).fill("결과")
  await dialog().getByRole("button", { name: "압축하기", exact: true }).click()
  await dialog().getByRole("alert").waitFor()
  await page.keyboard.press("Escape")
})

test("search in an archive reaches the folders below", async () => {
  await goTo(at("고객사례 pdf.zip"))
  await row("새 폴더").waitFor()
  await page.getByLabel("하위 폴더까지 찾기").fill("인터뷰")
  await row("C사 인터뷰.docx").waitFor()
  assert.equal(await page.locator("tr[data-row]").count(), 1)
  assert.match(await row("C사 인터뷰.docx").innerText(), /새 폴더\\2026/)
  await shot("11-search")
  await row("C사 인터뷰.docx").click()
  await tool("압축 풀기").click()
  await dialog().getByLabel("저장할 위치").fill(at("찾아서 풀기"))
  await dialog().getByRole("button", { name: "압축 풀기", exact: true }).click()
  await toast("압축을 풀었습니다")
  assert.ok(fs.existsSync(at("찾아서 풀기", "새 폴더", "2026", "C사 인터뷰.docx")))
})

test("a folder with many files: only the visible part is drawn, keys reach every file", async () => {
  fs.mkdirSync(at("많은 파일"))
  for (let i = 1; i <= 1500; i++) fs.writeFileSync(at("많은 파일", `f${i}.txt`), "")
  await goTo(at("많은 파일"))
  await row("f1.txt").first().click()
  assert.ok((await page.locator("tr[data-row]").count()) < 60)
  const visible = (name) =>
    page.waitForFunction((n) => {
      const r = [...document.querySelectorAll("tr[data-row]")].find((e) => e.dataset.row.endsWith(`\\${n}`))?.getBoundingClientRect()
      const box = document.querySelector("[data-slot=table-container]").getBoundingClientRect()
      return r && r.top >= box.top + 35 && r.bottom <= box.bottom + 1
    }, name)
  await page.keyboard.press("End")
  await visible("f1500.txt")
  await page.keyboard.press("PageUp")
  await page.keyboard.press("Home")
  await visible("f1.txt")
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown")
  assert.match(await page.getByRole("status").first().innerText(), /중 4개 선택/)
  await page.keyboard.press("Shift+ArrowUp")
  assert.match(await page.getByRole("status").first().innerText(), /중 3개 선택/)
  await page.locator("[data-slot=table-container]").evaluate((e) => (e.scrollTop = 30000))
  await visible("f755.txt")
})

test("hashes a file and compares it", async () => {
  await goTo(at("원본", "새 폴더"))
  await row("표지 이미지.png").click({ button: "right" })
  await page.getByRole("menuitem", { name: "해시 계산" }).click()
  await dialog().getByText("SHA256", { exact: true }).waitFor()
  const sha = crypto.createHash("sha256").update(fs.readFileSync(at("원본", "새 폴더", "표지 이미지.png"))).digest("hex")
  await dialog().getByLabel("비교할 해시").fill(sha.toUpperCase())
  await dialog().getByText("SHA256와 일치합니다.").waitFor()
  await shot("7-hash")
  await page.keyboard.press("Escape")
})

test("trash asks first, filter and folders work", async () => {
  await row("안내.txt").click()
  await page.keyboard.press("Delete")
  await page.getByRole("alertdialog").getByRole("button", { name: "휴지통으로 이동" }).click()
  await toast("휴지통으로 옮겼습니다")
  assert.deepEqual((await app.evaluate(() => globalThis.calls)).filter(([k]) => k === "trash"), [["trash", at("원본", "새 폴더", "안내.txt")]])
  await page.getByLabel("이 폴더에서 찾기").fill("사례")
  assert.equal(await page.locator("tr[data-row]").count(), 2)
  await page.getByLabel("이 폴더에서 찾기").fill("없는 이름")
  await page.getByText("찾는 파일이 없습니다").waitFor()
  await page.getByLabel("이 폴더에서 찾기").fill("")
  await button("더 보기").click()
  await page.getByRole("menuitem", { name: "새 폴더" }).click()
  await dialog().getByLabel("이름").fill("만든 폴더")
  await button("만들기").click()
  await row("만든 폴더").waitFor()
  await button("위로").click()
  await row("결과.7z").waitFor()
})

test("dark mode and the narrow window", async () => {
  await button("더 보기").click()
  await page.getByRole("menuitem", { name: "설정" }).click()
  await dialog().getByRole("radio", { name: "어둡게" }).click()
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"))
  await shot("8-settings-dark")
  await page.keyboard.press("Escape")
  await goTo(at("고객사례 pdf.zip"))
  await page.getByRole("heading", { name: "고객사례 pdf.zip" }).waitFor()
  await row("새 폴더").dblclick()
  await row("A사 도입 사례.pdf").click()
  await shot("9-dark")
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 480))
  await shot("10-narrow")
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert.equal(overflow, 0)
})

test("nothing was logged as an error", () => assert.deepEqual(problems, []))

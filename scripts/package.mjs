// Builds release/Dotori-win32-x64 with only the files the app needs at run time.
import fs from "node:fs"
import path from "node:path"
import { packager } from "@electron/packager"

const root = path.resolve(import.meta.dirname, "..")
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
const stage = path.join(root, "release", "stage")
fs.rmSync(stage, { recursive: true, force: true })
for (const item of ["electron", "dist", "public"]) fs.cpSync(path.join(root, item), path.join(stage, item), { recursive: true })
const { name, productName, version, description, type, main } = pkg
fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({ name, productName, version, description, type, main }))

const [built] = await packager({
  dir: stage,
  out: path.join(root, "release"),
  name: productName,
  executableName: "Dotori",
  platform: "win32",
  arch: "x64",
  electronVersion: JSON.parse(fs.readFileSync(path.join(root, "node_modules/electron/package.json"), "utf8")).version,
  icon: path.join(root, "public", "app.ico"),
  asar: true,
  overwrite: true,
  appCopyright: `Copyright © 2026 ${pkg.author}`,
  win32metadata: { FileDescription: productName, ProductName: productName, InternalName: "Dotori", OriginalFilename: "Dotori.exe" },
})
// The packager stores Korean folder names in split-up letters, which other tools then cannot find.
const out = path.join(root, "release", "Dotori-win32-x64")
fs.rmSync(out, { recursive: true, force: true })
fs.renameSync(built, out)
for (const file of fs.readdirSync(path.join(out, "locales"))) if (!/^(ko|en-US)\.pak$/.test(file)) fs.rmSync(path.join(out, "locales", file))
// The engine, taken unchanged from the 7-Zip installed on this PC, together with its license.
const sevenZip = path.join(process.env.ProgramFiles, "7-Zip")
for (const file of ["7z.exe", "7z.dll", "7z.sfx", "License.txt"]) {
  fs.mkdirSync(path.join(out, "resources", "7-zip"), { recursive: true })
  fs.copyFileSync(path.join(sevenZip, file), path.join(out, "resources", "7-zip", file))
}
fs.copyFileSync(path.join(root, "electron", "alzip", "LICENSE.txt"), path.join(out, "resources", "alzip-license.txt"))
// Explorer shows this for .zip files. It cannot read icons inside app.asar.
fs.copyFileSync(path.join(root, "public", "zip-file.ico"), path.join(out, "resources", "zip-file.ico"))
// Only WebGPU and WebGL need these 31 MB, and the app uses neither.
for (const file of ["dxcompiler.dll", "vk_swiftshader.dll", "vk_swiftshader_icd.json", "vulkan-1.dll"]) fs.rmSync(path.join(out, file), { force: true })
fs.rmSync(stage, { recursive: true, force: true })
console.log(path.relative(root, out))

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
  win32metadata: { FileDescription: productName, ProductName: productName, InternalName: "Dotori", OriginalFilename: "Dotori.exe" },
})
// The packager stores Korean folder names in split-up letters, which other tools then cannot find.
const out = path.join(root, "release", "Dotori-win32-x64")
fs.rmSync(out, { recursive: true, force: true })
fs.renameSync(built, out)
for (const file of fs.readdirSync(path.join(out, "locales"))) if (!/^(ko|en-US)\.pak$/.test(file)) fs.rmSync(path.join(out, "locales", file))
// Only WebGPU needs this 25 MB file, and the app does not use WebGPU.
fs.rmSync(path.join(out, "dxcompiler.dll"), { force: true })
fs.rmSync(stage, { recursive: true, force: true })
console.log(path.relative(root, out))

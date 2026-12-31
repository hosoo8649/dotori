import { useEffect, useState } from "react"
import { call } from "./api"

export type Settings = { theme: "system" | "light" | "dark"; mica: boolean; smart: boolean; openAfter: boolean; keepOrigin: boolean }
const DEFAULTS: Settings = { theme: "system", mica: true, smart: true, openAfter: false, keepOrigin: true }

function load(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("settings") ?? "{}") }
  } catch {
    return DEFAULTS
  }
}

export function useSettings(micaAvailable: boolean) {
  const [settings, setSettings] = useState(load)
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches)
  const mica = settings.mica && micaAvailable

  useEffect(() => {
    localStorage.setItem("settings", JSON.stringify(settings))
    void call("saveSettings", settings)
  }, [settings])
  useEffect(() => void call("setTheme", { theme: settings.theme }), [settings.theme])
  useEffect(() => {
    void call("setMica", { on: mica })
    document.documentElement.dataset.mica = mica ? "on" : "off"
  }, [mica])
  useEffect(() => {
    const query = matchMedia("(prefers-color-scheme: dark)")
    const update = () => setDark(query.matches)
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  useEffect(() => void document.documentElement.classList.toggle("dark", dark), [dark])

  return { settings, dark, update: (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch })) }
}

// Saved passwords. Windows encrypts them for the signed-in account (DPAPI), so the file is useless on another PC or account.
const crypto = require("node:crypto")
const fsp = require("node:fs/promises")

const MOST = 200

// lock turns text into bytes that only this Windows account can turn back with unlock.
module.exports = function passwordStore(file, { lock, unlock }) {
  let list = null
  let last = Promise.resolve()
  const load = async () => {
    if (list) return list
    const data = await fsp.readFile(file).catch((e) => {
      if (e.code === "ENOENT") return null
      throw e
    })
    // Another read can have finished meanwhile, and its list may already have been changed.
    return (list ??= data ? JSON.parse(unlock(data)) : [])
  }
  // One change at a time, each starting from the result of the one before.
  const change = (make) => {
    const mine = last.catch(() => {}).then(async () => {
      const next = make(await load())
      if (next === list) return
      // Written to a second file first, so that a power cut cannot take the old list along.
      await fsp.writeFile(`${file}.new`, lock(JSON.stringify(next)))
      await fsp.rename(`${file}.new`, file)
      list = next
    })
    last = mine
    return mine
  }
  return {
    // The passwords themselves are only handed out one at a time.
    names: async () => (await load()).map(({ id, name }) => ({ id, name })),
    reveal: async (id) => (await load()).find((p) => p.id === id)?.password ?? null,
    all: async () => (await load()).map((p) => p.password),
    add: (name, password) =>
      change((old) => {
        if (!password || old.some((p) => p.password === password)) return old
        return [{ id: crypto.randomUUID(), name: name.trim() || "이름 없는 암호", password }, ...old].slice(0, MOST)
      }),
    remove: (id) => change((old) => (old.some((p) => p.id === id) ? old.filter((p) => p.id !== id) : old)),
  }
}

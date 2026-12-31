// ALZip's own formats, .alz and .egg, which 7-Zip cannot read. They can be opened but not written.
const fsp = require("node:fs/promises")
const path = require("node:path")
const { Worker } = require("node:worker_threads")

const TYPES = { "ALZ\x01": "alz", EGGA: "egg" }
// Goes by what is in the file, because other programs use the name .egg too.
async function typeOf(file) {
  const handle = await fsp.open(file, "r").catch(() => null)
  if (!handle) return null
  try {
    return TYPES[(await handle.read(Buffer.alloc(4), 0, 4, 0)).buffer.toString("latin1")] ?? null
  } finally {
    await handle.close()
  }
}

// command: list, extract, test, read or match. Rejects with { code, message }.
function run(command, job, { signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const cancelled = { code: "CANCELLED", message: "작업을 취소했습니다." }
    if (signal?.aborted) return reject(cancelled)
    const worker = new Worker(path.join(__dirname, "alzip", "worker.js"), { workerData: { ...job, command } })
    let shown = -1
    const finish = (settle, value) => {
      signal?.removeEventListener("abort", stop)
      // The files it was writing are only free again after it has ended.
      worker.terminate().then(() => settle(value))
    }
    const stop = () => finish(reject, cancelled)
    signal?.addEventListener("abort", stop, { once: true })
    worker.on("message", (m) => {
      if (m.error) finish(reject, m.error)
      else if (!("percent" in m)) finish(resolve, m.result)
      else if (m.percent !== shown) onProgress?.((shown = m.percent))
    })
    worker.on("error", (e) => finish(reject, { code: "FAILED", message: `압축 파일을 읽지 못했습니다. (${e.message})` }))
  })
}

module.exports = { typeOf, run }

import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

function readBackendVersion(): string {
  try {
    const pkgPath = resolve(process.cwd(), "package.json")
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }
    return pkg.version || "0.1.0"
  } catch {
    return "0.1.0"
  }
}

export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.status(200).json({
    ok: true,
    version: readBackendVersion(),
  })
}

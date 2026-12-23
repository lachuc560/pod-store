import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { createServer } from "node:net"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

function findFreePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => res(port))
    })
    srv.on("error", rej)
  })
}

describe("Item 9 (Finding 04): production server startup runs demo_data_rows check before listening", () => {
  it("spawns built production server against DB with demo rows and exits non-zero naming demo_data_rows", async () => {
    const backendDir = resolve(__dirname, "../../..")
    const builtServerDir = resolve(backendDir, ".medusa/server")
    const isWin = process.platform === "win32"
    const medusaBin = resolve(backendDir, isWin ? "node_modules/.bin/medusa.cmd" : "node_modules/.bin/medusa")

    expect(existsSync(builtServerDir)).toBe(true)
    expect(existsSync(medusaBin)).toBe(true)

    const port = await findFreePort()
    const rand = () => randomBytes(32).toString("hex")
    const suffix = randomBytes(4).toString("hex")
    const pgUser = `t14_boot_${suffix}`
    const pgPass = rand()
    const redisUser = `t14_boot_${suffix}`
    const redisPass = rand()

    // Provision temporary strong-password Postgres role + Redis ACL user inside podstore compose
    // so production secret checks pass and startup reaches validateStartupConfigLoader -> demo_data_rows.
    execFileSync("docker", [
      "exec",
      "podstore-postgres-1",
      "psql",
      "-U",
      "podstore",
      "-d",
      "podstore",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `CREATE ROLE "${pgUser}" LOGIN SUPERUSER PASSWORD '${pgPass}';`,
    ])
    execFileSync("docker", [
      "exec",
      "podstore-redis-1",
      "redis-cli",
      "ACL",
      "SETUSER",
      redisUser,
      "on",
      `>${redisPass}`,
      "~*",
      "&*",
      "+@all",
    ])

    try {
      const env: Record<string, string> = {
        ...(process.env as Record<string, string>),
        NODE_ENV: "production",
        PORT: String(port),
        MEDUSA_WORKER_MODE: "server",
        MEDUSA_DISABLE_ADMIN: "true",
        DATABASE_URL: `postgres://${pgUser}:${pgPass}@127.0.0.1:55433/podstore`,
        REDIS_URL: `redis://${redisUser}:${redisPass}@127.0.0.1:56379`,
        STORE_URL: "https://localhost:58443",
        STOREFRONT_URL: "https://localhost:58443",
        MEDUSA_BACKEND_URL: "https://localhost:58443",
        DOMAIN: "localhost",
        POSTGRES_PASSWORD: pgPass,
        REDIS_PASSWORD: redisPass,
        JWT_SECRET: rand(),
        COOKIE_SECRET: rand(),
        REVIEW_TOKEN_SECRET: rand(),
        REVALIDATE_SECRET: rand(),
        ASSET_SIGNING_SECRET: rand(),
        BFF_AUTH_SECRET: rand(),
        MEILI_MASTER_KEY: rand(),
        MEILI_INDEX_KEY: rand(),
        MEILI_SEARCH_KEY: rand(),
        DEMO_DATA: "0",
        DEMO_CATALOG: "1",
        ALLOW_DRY_FULFIL: "1",
        ALLOW_PLACEHOLDER_TAX: "1",
        ALLOW_PLACEHOLDER_COSTS: "1",
        ALLOW_NO_LIVE_PAYMENTS: "1",
        ALLOW_FILE_MAIL: "1",
      }

      const result = await new Promise<{ code: number | null; output: string }>((resolvePromise) => {
        const child = isWin
          ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", medusaBin, "start", "-p", String(port)], {
              cwd: builtServerDir,
              env,
              stdio: ["ignore", "pipe", "pipe"],
            })
          : spawn(medusaBin, ["start", "-p", String(port)], {
              cwd: builtServerDir,
              env,
              stdio: ["ignore", "pipe", "pipe"],
            })
        let output = ""
        child.stdout.on("data", (d) => {
          output += d.toString("utf8")
        })
        child.stderr.on("data", (d) => {
          output += d.toString("utf8")
        })
        const timer = setTimeout(() => {
          child.kill("SIGKILL")
          resolvePromise({ code: -1, output: `${output}\n[TIMEOUT]` })
        }, 45_000)

        child.on("exit", (code) => {
          clearTimeout(timer)
          resolvePromise({ code, output })
        })
      })

      expect(result.code).not.toBe(0)
      expect(result.code).not.toBe(-1)
      expect(result.output).toContain("demo_data_rows")
      expect(result.output).not.toContain(`Server is ready on port: ${port}`)
    } finally {
      try {
        execFileSync("docker", [
          "exec",
          "podstore-postgres-1",
          "psql",
          "-U",
          "podstore",
          "-d",
          "podstore",
          "-c",
          `DROP ROLE IF EXISTS "${pgUser}";`,
        ])
      } catch {
        // ignore cleanup error
      }
      try {
        execFileSync("docker", [
          "exec",
          "podstore-redis-1",
          "redis-cli",
          "ACL",
          "DELUSER",
          redisUser,
        ])
      } catch {
        // ignore cleanup error
      }
    }
  }, 60_000)
})

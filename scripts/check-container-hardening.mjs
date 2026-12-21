#!/usr/bin/env node
/**
 * Item 11 (F28) scripted check: parses infra/docker-compose.prod.yml via `docker compose config --format json`
 * and verifies EVERY service has:
 *   - read_only: true
 *   - tmpfs containing /tmp
 *   - cap_drop containing ALL
 *   - security_opt containing no-new-privileges:true
 *   - mem_limit set (> 0)
 *   - logging with max-size and max-file rotation options
 */
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"

const root = process.cwd()
const raw = execFileSync(
  "docker",
  [
    "compose",
    "-f",
    resolve(root, "infra/docker-compose.prod.yml"),
    "--env-file",
    resolve(root, "infra/.env.prod.example"),
    "config",
    "--format",
    "json",
  ],
  { encoding: "utf8" }
)

const cfg = JSON.parse(raw)
const services = cfg.services || {}
const errors = []

for (const [name, svc] of Object.entries(services)) {
  if (svc.read_only !== true) {
    errors.push(`${name}: missing read_only: true`)
  }
  const tmpfs = Array.isArray(svc.tmpfs) ? svc.tmpfs : []
  if (!tmpfs.some((t) => String(t).startsWith("/tmp"))) {
    errors.push(`${name}: missing tmpfs mount for /tmp`)
  }
  const capDrop = Array.isArray(svc.cap_drop) ? svc.cap_drop : []
  if (!capDrop.includes("ALL")) {
    errors.push(`${name}: missing cap_drop: [ALL]`)
  }
  const secOpt = Array.isArray(svc.security_opt) ? svc.security_opt : []
  if (!secOpt.includes("no-new-privileges:true")) {
    errors.push(`${name}: missing security_opt: [no-new-privileges:true]`)
  }
  if (!svc.mem_limit || Number(svc.mem_limit) <= 0) {
    errors.push(`${name}: missing mem_limit`)
  }
  const logOpts = svc.logging?.options || {}
  if (!logOpts["max-size"] || !logOpts["max-file"]) {
    errors.push(`${name}: missing logging rotation options (max-size, max-file)`)
  }
}

// Also verify private_data volume is mounted on backend-server & backend-worker at /app/data/private
for (const b of ["backend-server", "backend-worker"]) {
  const vols = services[b]?.volumes || []
  const hasPrivate = vols.some((v) => v.target === "/app/data/private" && v.source === "private_data")
  if (!hasPrivate) {
    errors.push(`${b}: missing named volume private_data mounted at /app/data/private`)
  }
}

if (errors.length > 0) {
  console.error("FAIL: Container hardening check (F28/F8) failed:")
  for (const e of errors) console.error("  -", e)
  process.exit(1)
}

console.log(
  `PASS: All ${Object.keys(services).length} production services pass hardening (read_only, tmpfs /tmp, cap_drop ALL, no-new-privileges, mem_limit, log rotation) and durable /app/data/private`
)

import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { ADMIN_ROLES } from "../lib/admin-rbac"

/**
 * Gives an admin user a role:
 *   ADMIN_EMAIL=person@shop.com ADMIN_ROLE=support pnpm --filter backend run admin:set-role
 */
export default async function setAdminRole({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase()
  const role = (process.env.ADMIN_ROLE || "").trim().toLowerCase()
  if (!email || !(ADMIN_ROLES as readonly string[]).includes(role)) {
    throw new Error(`Set ADMIN_EMAIL and ADMIN_ROLE (one of: ${ADMIN_ROLES.join(", ")}).`)
  }
  const userService = container.resolve(Modules.USER)
  const [user] = await userService.listUsers({ email })
  if (!user) throw new Error(`No admin user has the email ${email}.`)
  await userService.updateUsers({ id: user.id, metadata: { ...(user.metadata || {}), pod_role: role } })
  logger.info(`Admin ${email} now has the role "${role}".`)
}

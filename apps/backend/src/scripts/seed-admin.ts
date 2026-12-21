import { ExecArgs } from "@medusajs/framework/types"
import { MedusaModule } from "@medusajs/framework/modules-sdk"
import {
  ContainerRegistrationKeys,
  Modules,
  RBAC_SUPER_ADMIN_ROLE_ID,
} from "@medusajs/framework/utils"
import { createUsersWorkflow } from "@medusajs/medusa/core-flows"

export default async function seedAdmin({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const userService = container.resolve(Modules.USER)
  const authService = container.resolve(Modules.AUTH)

  const email = process.env.MEDUSA_ADMIN_EMAIL
  const password = process.env.MEDUSA_ADMIN_PASSWORD
  const firstName = process.env.MEDUSA_ADMIN_FIRST_NAME || "Store"
  const lastName = process.env.MEDUSA_ADMIN_LAST_NAME || "Admin"

  if (!email || !password) {
    throw new Error(
      "MEDUSA_ADMIN_EMAIL and MEDUSA_ADMIN_PASSWORD must be set in apps/backend/.env"
    )
  }

  const existingUsers = await userService.listUsers({ email })
  let user = existingUsers[0]

  if (!user) {
    let userRoles: { role_id: string }[] = []
    if (MedusaModule.isInstalled(Modules.RBAC)) {
      const rbacService = container.resolve(Modules.RBAC)
      const superAdminRoles = await rbacService.listRbacRoles({
        id: RBAC_SUPER_ADMIN_ROLE_ID,
      })
      if (superAdminRoles.length > 0) {
        userRoles = [{ role_id: superAdminRoles[0].id }]
      }
    }

    const { result } = await createUsersWorkflow(container).run({
      input: {
        users: [
          {
            email,
            first_name: firstName,
            last_name: lastName,
            ...(userRoles.length > 0 ? { roles: userRoles } : {}),
          },
        ],
      },
    })
    user = result[0]
    logger.info(`Created admin user ${email} (${user.id})`)
  } else {
    logger.info(`Admin user ${email} already exists (${user.id}); skipping user creation`)
  }

  const existingIdentities = await authService.listProviderIdentities({
    entity_id: email,
    provider: "emailpass",
  })

  if (existingIdentities.length === 0) {
    const { authIdentity, error } = await authService.register("emailpass", {
      body: {
        email,
        password,
      },
    })
    if (error || !authIdentity) {
      throw new Error(`Failed to register emailpass identity for ${email}: ${error ?? "unknown error"}`)
    }
    await authService.updateAuthIdentities({
      id: authIdentity.id,
      app_metadata: {
        user_id: user.id,
      },
    })
    logger.info(`Registered emailpass auth identity for ${email}`)
  } else {
    const identity = existingIdentities[0]
    if (identity.auth_identity_id) {
      await authService.updateAuthIdentities({
        id: identity.auth_identity_id,
        app_metadata: {
          user_id: user.id,
        },
      })
    }
    logger.info(`Auth identity for ${email} already exists; ensured user_id link`)
  }
}

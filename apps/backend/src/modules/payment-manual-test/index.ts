import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import ManualTestPaymentProviderService from "./service"

export default ModuleProvider(Modules.PAYMENT, {
  services: [ManualTestPaymentProviderService],
})

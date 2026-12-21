import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import PodStandardShippingProviderService from "./service"

export default ModuleProvider(Modules.FULFILLMENT, {
  services: [PodStandardShippingProviderService],
})

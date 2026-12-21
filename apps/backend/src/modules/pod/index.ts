import { Module } from "@medusajs/framework/utils"
import validateStartupConfigLoader from "./loaders/validate-startup-config"
import PodModuleService from "./service"

export const POD_MODULE = "pod"

export default Module(POD_MODULE, {
  service: PodModuleService,
  loaders: [validateStartupConfigLoader],
})

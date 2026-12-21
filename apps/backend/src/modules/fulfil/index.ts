import { Module } from "@medusajs/framework/utils"
import validateRoutingLoader from "./loaders/validate-routing"
import FulfilModuleService from "./service"

export const FULFIL_MODULE = "fulfil"

export default Module(FULFIL_MODULE, {
  service: FulfilModuleService,
  loaders: [validateRoutingLoader],
})

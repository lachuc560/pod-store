import { defineLink } from "@medusajs/framework/utils"
import ProductModule from "@medusajs/medusa/product"
import PodModule from "../modules/pod"

export default defineLink(
  {
    linkable: ProductModule.linkable.product,
    isList: true,
  },
  PodModule.linkable.podTemplate
)

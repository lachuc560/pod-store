import type { ProductDetailPayload } from "./product"

/**
 * Product data for `ProductPageClient`, without what the server already rendered, so the page
 * does not ship the same text and dates twice.
 */
export function toClientProductDetail(detail: ProductDetailPayload): ProductDetailPayload {
  const defaultDeliveryKey = detail.delivery_estimate
    ? JSON.stringify(detail.delivery_estimate)
    : null
  return {
    ...detail,
    siblings: [],
    shipping: null,
    payment_options: detail.payment_options
      ? {
          ...detail.payment_options,
          enabled_methods: [],
        }
      : null,
    template: {
      ...detail.template,
      id: "",
      category_path: "",
      personaliser_fingerprint: null,
    },
    product: {
      ...detail.product,
      pitch: "",
      rating: null,
      review_count: 0,
      real_review_count: 0,
      real_rating: null,
      categories: [],
      options: detail.template.option_axes.length > 0 ? [] : detail.product.options,
      variants: detail.product.variants.map((v) => ({
        ...v,
        ship_from: null,
        production_days_min: null,
        production_days_max: null,
        delivery_estimate:
          v.delivery_estimate && JSON.stringify(v.delivery_estimate) === defaultDeliveryKey
            ? null
            : v.delivery_estimate,
      })),
    },
    design: {
      ...detail.design,
      id: "",
      uid: "",
      title: "",
      pitch: "",
      tags: { recipient: [], occasion: [], interest: [], style: [] },
    },
  }
}

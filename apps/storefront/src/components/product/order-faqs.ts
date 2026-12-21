/**
 * Order FAQs shown on a product page are filtered by product kind, so a mug never shows
 * "Can I order multiple sizes of the same shirt or hoodie?".
 *
 * A FAQ entry in data/site.json may carry `appliesTo: ["apparel" | "personalised" | "other"]`.
 * Entries without it are scoped from their question wording; anything not clearly about
 * apparel or personalisation applies to every product.
 */

export type ProductFaqKind = "apparel" | "personalised" | "other"

export interface ScopableFaq {
  question: string
  answer: string
  appliesTo?: unknown
}

const KINDS: ReadonlySet<string> = new Set(["apparel", "personalised", "other"])

const APPAREL_PATTERN =
  /\b(shirts?|t-shirts?|tees?|hoodies?|sweatshirts?|sweaters?|apparel|clothing|garments?|sizes?|sizing|fit)\b/i
const PERSONALISED_PATTERN =
  /\b(personali[sz]\w*|customi[sz]\w*|live preview|spelling|your photo|names?)\b/i

/** Kinds a FAQ applies to, or null when it applies to every product. */
export function faqScope(faq: ScopableFaq): ProductFaqKind[] | null {
  if (Array.isArray(faq.appliesTo)) {
    const kinds = faq.appliesTo.filter(
      (k): k is ProductFaqKind => typeof k === "string" && KINDS.has(k)
    )
    if (kinds.length > 0) return kinds
  }
  const kinds: ProductFaqKind[] = []
  if (APPAREL_PATTERN.test(faq.question)) kinds.push("apparel")
  if (PERSONALISED_PATTERN.test(faq.question)) kinds.push("personalised")
  return kinds.length > 0 ? kinds : null
}

/** Kinds a product belongs to: a personalised T-shirt is both apparel and personalised. */
export function productFaqKinds(product: {
  isApparel: boolean
  isPersonalised: boolean
}): Set<ProductFaqKind> {
  const kinds = new Set<ProductFaqKind>()
  if (product.isApparel) kinds.add("apparel")
  if (product.isPersonalised) kinds.add("personalised")
  if (kinds.size === 0) kinds.add("other")
  return kinds
}

export function filterOrderFaqs<T extends ScopableFaq>(
  faqs: readonly T[],
  product: { isApparel: boolean; isPersonalised: boolean }
): T[] {
  const kinds = productFaqKinds(product)
  return faqs.filter((faq) => {
    const scope = faqScope(faq)
    return scope === null || scope.some((k) => kinds.has(k))
  })
}

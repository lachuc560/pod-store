import { readFileSync } from "node:fs"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { RelatedSearchTile } from "@/lib/related-products"
import type { SearchProductHit } from "@/lib/search"
import {
  imageColourFromStageVariants,
  previewColourCaption,
  swatchFillsFor,
} from "../colour-options"
import { faqScope, filterOrderFaqs } from "../order-faqs"
import { labelForTopicSlug, refineRelatedSearchTiles } from "../related-search-tiles"
import { ExpressCheckoutButtons, shouldShowExpressStripe } from "../ProductPageClient"
import { ReviewStars } from "../ReviewStars"

const SITE_FAQS = [
  { question: "Will my item look like the live preview?", answer: "a" },
  { question: "How long do production and shipping take?", answer: "b" },
  { question: "Can I change my personalization after placing an order?", answer: "c" },
  { question: "What if my order arrives damaged or misprinted?", answer: "d" },
  { question: "Can I order multiple sizes of the same shirt or hoodie?", answer: "e" },
]

describe("order FAQs filtered by product kind", () => {
  it("never shows the apparel sizes question on a mug", () => {
    const questions = filterOrderFaqs(SITE_FAQS, { isApparel: false, isPersonalised: true }).map(
      (f) => f.question
    )
    expect(questions).not.toContain("Can I order multiple sizes of the same shirt or hoodie?")
    expect(questions).toContain("Will my item look like the live preview?")
    expect(questions).toContain("How long do production and shipping take?")
  })

  it("shows sizes but not personalization questions on a plain hoodie", () => {
    const questions = filterOrderFaqs(SITE_FAQS, { isApparel: true, isPersonalised: false }).map(
      (f) => f.question
    )
    expect(questions).toEqual([
      "How long do production and shipping take?",
      "What if my order arrives damaged or misprinted?",
      "Can I order multiple sizes of the same shirt or hoodie?",
    ])
  })

  it("shows both kinds on a personalized T-shirt", () => {
    expect(filterOrderFaqs(SITE_FAQS, { isApparel: true, isPersonalised: true })).toHaveLength(5)
  })

  it("a plain non-apparel product only gets the general questions", () => {
    expect(
      filterOrderFaqs(SITE_FAQS, { isApparel: false, isPersonalised: false }).map((f) => f.answer)
    ).toEqual(["b", "d"])
  })

  it("an explicit appliesTo field wins over the wording", () => {
    expect(faqScope({ question: "Can I order sizes?", answer: "", appliesTo: ["other"] })).toEqual([
      "other",
    ])
    expect(faqScope({ question: "Anything", answer: "", appliesTo: ["bogus"] })).toBeNull()
  })
})

function hit(overrides: Partial<SearchProductHit> & { id: string }): SearchProductHit {
  return {
    handle: overrides.id,
    title: `Product ${overrides.id}`,
    product_type: "mug",
    price_min: 19.95,
    compare_at_price: null,
    thumbnail: `/img/${overrides.id}.jpg`,
    recipient: [],
    occasion: [],
    interest: [],
    style: [],
    demo: false,
    ...overrides,
  }
}

function tile(key: string, label: string, image: string): RelatedSearchTile {
  const slug = key.split(":")[1]
  return {
    key,
    label,
    href: key.startsWith("topic:") ? `/explore/${slug}` : `/shop/${slug}`,
    image,
    imageAlt: label,
    count: 3,
  }
}

describe("explore related searches tiles", () => {
  const hits = [
    hit({ id: "mom-mug", recipient: ["mom", "her", "mothers"] }),
    hit({ id: "dad-mug", recipient: ["dad", "fathers"] }),
    hit({ id: "parents-sign", product_type: "sign", recipient: ["parents"] }),
    hit({ id: "bday-mug", occasion: ["birthday"], thumbnail: "/img/mom-mug.jpg" }),
  ]

  it("drops near-duplicate terms and writes correct English labels", () => {
    const out = refineRelatedSearchTiles(
      [
        tile("topic:mothers", "Mothers Gifts", "/img/mom-mug.jpg"),
        tile("topic:her", "Her Gifts", "/img/mom-mug.jpg"),
        tile("topic:mom", "Mom Gifts", "/img/mom-mug.jpg"),
        tile("topic:fathers", "Fathers Gifts", "/img/dad-mug.jpg"),
        tile("topic:parents", "Parents Gifts", "/img/mom-mug.jpg"),
        tile("topic:birthday", "Birthday Gifts", "/img/mom-mug.jpg"),
      ],
      hits
    )
    expect(out.map((t) => t.label)).toEqual([
      "Gifts for Mom",
      "Gifts for Dad",
      "Gifts for Parents",
      "Birthday gifts",
    ])
    expect(out.map((t) => t.label).join(" ")).not.toMatch(/\b(Mothers|Fathers|Parents) Gifts\b/)
  })

  it("never repeats a photo: each term gets its own top hit or an icon tile", () => {
    const out = refineRelatedSearchTiles(
      [
        tile("topic:mom", "Mom Gifts", "/img/mom-mug.jpg"),
        tile("topic:parents", "Parents Gifts", "/img/mom-mug.jpg"),
        tile("topic:birthday", "Birthday Gifts", "/img/mom-mug.jpg"),
      ],
      hits
    )
    expect(out[0].image).toBe("/img/mom-mug.jpg")
    expect(out[1].image).toBe("/img/parents-sign.jpg")
    // The only birthday photo is already used by "Gifts for Mom", so this tile shows an icon.
    expect(out[2].image).toBeNull()
    const images = out.map((t) => t.image).filter(Boolean)
    expect(new Set(images).size).toBe(images.length)
  })

  it("keeps curated site labels that are not auto-built", () => {
    const out = refineRelatedSearchTiles([tile("topic:pets", "Pet Lovers", "/img/pets.jpg")], [])
    expect(out[0].label).toBe("Pet Lovers")
    expect(out[0].image).toBe("/img/pets.jpg")
  })

  it("labels occasions with apostrophes", () => {
    expect(labelForTopicSlug("mothers-day", false)).toBe("Mother's Day gifts")
    expect(labelForTopicSlug("fathers-day", false)).toBe("Father's Day gifts")
    expect(labelForTopicSlug("pet-lovers", false)).toBe("Gifts for pet lovers")
  })
})

describe("color swatches and preview caption", () => {
  const colours = ["Black", "White", "Heather Gray"]

  it("uses swatches only when every color has a known fill", () => {
    expect(swatchFillsFor(colours)?.size).toBe(3)
    expect(swatchFillsFor(["Black", "Galaxy Swirl"])).toBeNull()
  })

  it("says the preview may differ when the picture color is unknown", () => {
    const imageColour = imageColourFromStageVariants({
      colourAxisName: "Color",
      colourValues: colours,
      selectedColour: "Black",
      displayedImage: "/img/tee.jpg",
      stageVariants: null,
    })
    expect(previewColourCaption({ colourValues: colours, selectedColour: "Black", imageColour })).toBe(
      "Preview color may differ from your selection"
    )
  })

  it("names the picture color when it is known and differs", () => {
    const imageColour = imageColourFromStageVariants({
      colourAxisName: "Color",
      colourValues: colours,
      selectedColour: "Black",
      displayedImage: "/img/tee-grey.jpg?w=240",
      stageVariants: { "heather gray": "/img/tee-grey.jpg", white: "/img/tee-white.jpg" },
    })
    expect(imageColour).toBe("Heather Gray")
    expect(previewColourCaption({ colourValues: colours, selectedColour: "Black", imageColour })).toBe(
      "Shown in Heather Gray"
    )
  })

  it("shows no caption when the stage has a picture for the selected color", () => {
    const imageColour = imageColourFromStageVariants({
      colourAxisName: "Color",
      colourValues: colours,
      selectedColour: "White",
      displayedImage: "/img/tee-white.jpg",
      stageVariants: { "color=white|size=m": "/img/tee-white.jpg" },
    })
    expect(previewColourCaption({ colourValues: colours, selectedColour: "White", imageColour })).toBeNull()
  })

  it("shows no caption when there is only one color", () => {
    expect(
      previewColourCaption({ colourValues: ["Black"], selectedColour: "Black", imageColour: null })
    ).toBeNull()
  })
})

describe("review stars", () => {
  it("draws five stars and gives screen readers the number as text", () => {
    const html = renderToStaticMarkup(<ReviewStars rating={4} />)
    expect(html.match(/data-star="/g)).toHaveLength(5)
    expect(html.match(/data-star="full"/g)).toHaveLength(4)
    expect(html).toContain("Rated 4 out of 5 stars")
    expect(html).not.toContain("4 / 5")
  })
})

describe("product page title size", () => {
  it("is at least 2.5x the 16px body on every width", () => {
    const css = readFileSync(join(__dirname, "../ProductPageClient.module.css"), "utf8")
    const base = css.match(/\.title \{[^}]*\}/)?.[0] ?? ""
    expect(base).toContain("font-size: calc(var(--text-base) * 2.5)")
    expect(css).not.toMatch(/\.title \{[^}]*--text-4xl/)
  })
})

describe("product page express checkout buttons", () => {
  it("hides Apple Pay / Google Pay when express_stripe is false while keeping PayPal", () => {
    expect(
      shouldShowExpressStripe(
        { express_stripe: false, express_paypal: true, enabled_methods: [], pay_later: null },
        true
      )
    ).toBe(false)

    const html = renderToStaticMarkup(
      <ExpressCheckoutButtons showExpressStripe={false} showExpressPayPal={true} />
    )
    expect(html).toContain("Express checkout with PayPal")
    expect(html).toContain('/checkout?express=paypal')
    expect(html).not.toContain("Apple Pay")
    expect(html).not.toContain("Google Pay")
    expect(html).not.toContain("/checkout?express=stripe")
  })

  it("shows Apple Pay / Google Pay alongside PayPal when express_stripe is true and supported", () => {
    expect(
      shouldShowExpressStripe(
        { express_stripe: true, express_paypal: true, enabled_methods: [], pay_later: null },
        true
      )
    ).toBe(true)
    expect(
      shouldShowExpressStripe(
        { express_stripe: true, express_paypal: true, enabled_methods: [], pay_later: null },
        false
      )
    ).toBe(false)

    const html = renderToStaticMarkup(
      <ExpressCheckoutButtons showExpressStripe={true} showExpressPayPal={true} />
    )
    expect(html).toContain("Express checkout with Apple Pay / Google Pay")
    expect(html).toContain("/checkout?express=stripe")
    expect(html).toContain("Express checkout with PayPal")
    expect(html).toContain("/checkout?express=paypal")
  })

  it("renders nothing when both express options are disabled", () => {
    const html = renderToStaticMarkup(
      <ExpressCheckoutButtons showExpressStripe={false} showExpressPayPal={false} />
    )
    expect(html).toBe("")
  })
})

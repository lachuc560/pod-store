"use client"

import { useState } from "react"
import { PromoBanner } from "@/components/PromoBanner"
import { RegionSelector } from "@/components/RegionSelector"
import { SeasonalCountdown } from "@/components/SeasonalCountdown"
import { getAvailableSortOptions } from "@/lib/filters"
import { Listbox } from "@/ui/Listbox"
import { StoreImage } from "@/ui/StoreImage"
import listingStyles from "@/components/ListingView.module.css"
import styles from "./page.module.css"

const DEMO_REGIONS_ONE = [
  {
    id: "reg_us",
    name: "United States",
    currency_code: "USD",
    country_code: "US",
    label: "United States (USD)",
    countries: [{ iso_2: "US", display_name: "United States" }],
  },
]

const DEMO_REGIONS_MULTI = [
  ...DEMO_REGIONS_ONE,
  {
    id: "reg_ca",
    name: "Canada",
    currency_code: "CAD",
    country_code: "CA",
    label: "Canada (CAD)",
    countries: [{ iso_2: "CA", display_name: "Canada" }],
  },
]

export function T12Showcase() {
  const [introOpen, setIntroOpen] = useState(false)
  const [sortVal, setSortVal] = useState("featured")
  const activeEndDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString()

  const fullSortOptions = getAvailableSortOptions(["best_selling", "top_discount", "most_viewed"])
  const minimalSortOptions = getAvailableSortOptions([])

  return (
    <section
      className={styles.section}
      aria-labelledby="ui-t12-blocks"
      data-testid="showcase-t12-blocks"
    >
      <h2 id="ui-t12-blocks" className={styles.sectionTitle}>
        T12 Home, Listing, Promo, and Region Blocks
      </h2>

      <div className={styles.panel}>
        <h3>Seasonal countdown</h3>
        <SeasonalCountdown
          endDate={activeEndDate}
          endDateLabel="Order by December 20, 2026 for holiday delivery"
          initialNowMs={Date.now()}
        />
        <p className={styles.note}>
          Hidden condition: countdown and seasonal block hide automatically once current time passes
          site.seasonal.endDate (server hides the block; client island returns null when expired).
        </p>
      </div>

      <div className={styles.panel}>
        <h3>Listing promo banner with copy code</h3>
        <PromoBanner
          code="WELCOME10"
          text="Save 10% on eligible items with code WELCOME10 at checkout."
        />
        <p className={styles.note}>
          Hidden condition: banner is not rendered when site.json promo is missing, outside
          start/end dates, or does not exist as an active Medusa promotion.
        </p>
      </div>

      <div className={styles.panel}>
        <h3>Listing intro clamped to three lines with See more</h3>
        <div className={listingStyles.introWrap}>
          <p
            id="dev-ui-intro"
            className={`${listingStyles.intro} ${introOpen ? "" : listingStyles.introClamped}`}
          >
            Every design in our mug collection is printed to order from original artwork.
            Personalized pieces include a live preview so you can check exact spelling, dates, and
            lettering styles before adding to cart. Filter by occasion, recipient, style, or price
            to compare options with clear US delivery windows.
          </p>
          <button
            type="button"
            className={listingStyles.introToggle}
            aria-expanded={introOpen}
            aria-controls="dev-ui-intro"
            onClick={() => setIntroOpen((v) => !v)}
          >
            {introOpen ? "See less" : "See more"}
          </button>
        </div>
        <p className={styles.note}>
          Hidden condition: See more toggle is hidden when intro text is 130 characters or shorter.
        </p>
      </div>

      <div className={styles.panel}>
        <h3>Sub-type picture chips and Shop by occasion rail</h3>
        <div className={listingStyles.subTypeRow}>
          <span className={`${listingStyles.subTypePicChip} ${listingStyles.subTypePicChipSelected}`}>
            <span className={listingStyles.subTypeLabel}>All types</span>
            <span className={listingStyles.subTypeCount}>(24)</span>
          </span>
          <span className={listingStyles.subTypePicChip}>
            <StoreImage
              src="/img/garden-sales.jpg"
              alt=""
              width={28}
              height={28}
              className={listingStyles.subTypeThumb}
              aria-hidden="true"
            />
            <span className={listingStyles.subTypeLabel}>Mugs</span>
            <span className={listingStyles.subTypeCount}>(8)</span>
          </span>
          <span className={listingStyles.subTypePicChip}>
            <StoreImage
              src="/img/ornament-wreath.jpg"
              alt=""
              width={28}
              height={28}
              className={listingStyles.subTypeThumb}
              aria-hidden="true"
            />
            <span className={listingStyles.subTypeLabel}>Ornaments</span>
            <span className={listingStyles.subTypeCount}>(9)</span>
          </span>
        </div>
        <p className={styles.note}>
          Hidden conditions: product types with zero published products are omitted; Shop by
          occasion rail hides zero-count facets and is omitted on occasion-locked pages.
        </p>
      </div>

      <div className={styles.panel}>
        <h3>Dynamic sort options and Region display</h3>
        <div className={styles.row}>
          <Listbox
            label="With real data behind all extra sorts"
            options={fullSortOptions}
            value={sortVal}
            onChange={setSortVal}
          />
          <Listbox
            label="When extra sorts have no backing data"
            options={minimalSortOptions}
            value="featured"
            onChange={() => {}}
          />
        </div>
        <div className={styles.row}>
          <span>Single region (plain text, not a control):</span>
          <RegionSelector
            regions={DEMO_REGIONS_ONE}
            activeRegion={{
              regionId: "reg_us",
              countryCode: "US",
              currencyCode: "USD",
              regionName: "United States",
              label: "United States (USD)",
            }}
            variant="footer"
          />
        </div>
        <div className={styles.row}>
          <span>Multiple regions (Listbox control):</span>
          <RegionSelector
            regions={DEMO_REGIONS_MULTI}
            activeRegion={{
              regionId: "reg_us",
              countryCode: "US",
              currencyCode: "USD",
              regionName: "United States",
              label: "United States (USD)",
            }}
            variant="footer"
          />
        </div>
        <p className={styles.note}>
          Home visibility rules: Product-type strip hides when fewer than 2 types have published
          products. Each themed gift block in data/home.json hides when fewer than 2 matching
          published products exist. Picked for you hides on a first visit with empty localStorage.
          Reviews hide when fewer than 3 approved reviews exist. Gift guides hide when data/guides/
          is empty. Brand story hides when site.brandStory is absent.
        </p>
      </div>
    </section>
  )
}

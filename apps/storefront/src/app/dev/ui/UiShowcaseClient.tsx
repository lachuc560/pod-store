"use client"

import { Heart, ShoppingBag, SlidersHorizontal, Trash2 } from "lucide-react"
import dynamic from "next/dynamic"
import { useState } from "react"
import type { ListingLimit } from "@/lib/filters"
import {
  Breadcrumbs,
  Button,
  Chip,
  Drawer,
  EmptyState,
  ErrorState,
  IconButton,
  Listbox,
  Pagination,
  Price,
  ProductCard,
  type ProductCardItem,
  Rating,
  Skeleton,
} from "@/ui"
import styles from "./page.module.css"

const HeaderShowcase = dynamic(() => import("./HeaderShowcase").then((m) => m.HeaderShowcase), {
  ssr: false,
})
const T12Showcase = dynamic(() => import("./T12Showcase").then((m) => m.T12Showcase), {
  ssr: false,
})

const SORT_DEMO_OPTIONS = [
  { value: "featured", label: "Featured" },
  { value: "newest", label: "Newest" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "price_desc", label: "Price: high to low" },
] as const

const DEMO_DELIVERY_CHRISTMAS = {
  arrival_dates: { start: "2026-12-10", end: "2026-12-15" },
  next_holiday: {
    name: "Christmas",
    holiday_date: "2026-12-25",
    order_by_date: "2026-12-10",
    can_make_it: true,
  },
}

const DEMO_DELIVERY_PLAIN = {
  arrival_dates: { start: "2026-12-12", end: "2026-12-18" },
  next_holiday: null,
}

const DEMO_PRODUCTS_RATED_ROW: ProductCardItem[] = [
  {
    id: "demo_bestseller",
    handle: "wreath-ornament",
    title: "Family Name Wreath Ceramic Ornament",
    price_min: 12.95,
    compare_at_price: 16.95,
    ship_from: ["US"],
    thumbnail: "/img/ornament-wreath.jpg",
    hover_image: "/img/ornament-wreath-blank.jpg",
    is_personalised: true,
    badge: { kind: "bestseller", label: "Bestseller" },
    rating_avg: 4.8,
    rating_count: 23,
    colour_swatches: [
      { label: "Ink black", color: "#2b2623" },
      { label: "Berry", color: "#8c2f39" },
      { label: "Forest", color: "#2f5d4a" },
    ],
    option_hint: "2 sizes, 3 lettering styles",
    delivery_estimate: DEMO_DELIVERY_CHRISTMAS,
  },
  {
    id: "demo_popular",
    handle: "garden-mug",
    title: "Grandma's Garden Name Mug",
    price_min: 19.95,
    compare_at_price: 24.95,
    ship_from: ["US"],
    thumbnail: "/img/garden-sales.jpg",
    hover_image: "/img/mug-garden-blank.jpg",
    is_personalised: true,
    badge: { kind: "popular", label: "Popular now" },
    rating_avg: 4.5,
    rating_count: 9,
    colour_swatches: [
      { label: "Ink black", color: "#2b2623" },
      { label: "Forest", color: "#2f5d4a" },
      { label: "Navy", color: "#27406b" },
    ],
    option_hint: "2 sizes",
    delivery_estimate: DEMO_DELIVERY_CHRISTMAS,
  },
  {
    id: "demo_new",
    handle: "plaque-song",
    title: "Couple Song Lyrics Acrylic Plaque",
    price_min: 29.95,
    compare_at_price: null,
    ship_from: ["US"],
    thumbnail: "/img/plaque-sales.jpg",
    hover_image: "/img/plaque-song-blank.jpg",
    is_personalised: true,
    badge: { kind: "new", label: "New" },
    rating_avg: null,
    rating_count: 0,
    option_hint: "2 sizes",
    delivery_estimate: DEMO_DELIVERY_PLAIN,
  },
  {
    id: "demo_seasonal",
    handle: "blanket-family",
    title: "Personalized Family Fleece Blanket",
    price_min: 79.0,
    compare_at_price: 89.0,
    ship_from: ["US"],
    thumbnail: "/img/blanket-sales.jpg",
    hover_image: null,
    is_personalised: true,
    badge: { kind: "seasonal", label: "Holiday pick" },
    rating_avg: null,
    rating_count: 0,
    option_hint: "3 sizes",
    delivery_estimate: DEMO_DELIVERY_CHRISTMAS,
  },
]

const DEMO_PRODUCTS_UNRATED_ROW: ProductCardItem[] = [
  {
    id: "demo_sample",
    handle: "sample-hoodie",
    title: "Sample Coastal Print Heavyweight Hoodie With Overflow Color Dots",
    price_min: 44.0,
    compare_at_price: null,
    ship_from: ["US"],
    thumbnail: "/img/tshirt-sales.jpg",
    hover_image: null,
    is_personalised: false,
    demo: true,
    badge: { kind: "sample", label: "Sample design" },
    colour_swatches: [
      { label: "Black", color: "#1f2328" },
      { label: "White", color: "#ffffff" },
      { label: "Heather Gray", color: "#b5b9c0" },
      { label: "Navy", color: "#1e3150" },
      { label: "Forest Green", color: "#234d3a" },
      { label: "Sand", color: "#d6c8b2" },
      { label: "Charcoal", color: "#3b4048" },
      { label: "Maroon", color: "#6b1d2f" },
    ],
    option_hint: "6 sizes",
    delivery_estimate: DEMO_DELIVERY_PLAIN,
  },
  {
    id: "demo_no_badge_long",
    handle: "long-title-poster",
    title:
      "Everyday Dog Dad Printed Cotton Crewneck Tee With An Extra Long Descriptive Title To Verify Clean Two-Line Clamping",
    price_min: 24.0,
    compare_at_price: null,
    ship_from: ["US"],
    thumbnail: "/img/canvas-sales.jpg",
    hover_image: null,
    is_personalised: false,
    badge: null,
    option_hint: "3 sizes",
    delivery_estimate: null,
  },
  {
    id: "demo_no_estimate_vn",
    handle: "petplaque-plaque",
    title: "Paw Print Memorial Acrylic Plaque",
    price_min: 29.95,
    compare_at_price: 34.95,
    ship_from: ["VN"],
    thumbnail: "/img/petplaque-sales.jpg",
    hover_image: null,
    is_personalised: true,
    badge: null,
    option_hint: "2 sizes",
    delivery_estimate: null,
  },
  {
    id: "demo_minimal",
    handle: "light-moon",
    title: "Engraved Moon Night Light",
    price_min: 34.95,
    compare_at_price: null,
    ship_from: [],
    thumbnail: "/img/light-sales.jpg",
    hover_image: "/img/light-moon-blank.jpg",
    is_personalised: true,
    badge: null,
    option_hint: "2 sizes, 3 lettering styles",
    delivery_estimate: null,
  },
]

export function UiShowcaseClient() {
  const [sortValue, setSortValue] = useState("featured")
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [selectedChip, setSelectedChip] = useState(true)
  const [chipVisible, setChipVisible] = useState(true)
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState<ListingLimit>(20)
  const [favSelected, setFavSelected] = useState(false)

  return (
    <div className={styles.page}>
      <header className={styles.intro}>
        <h1 className={styles.heading}>UI Components</h1>
        <p className={styles.lead}>
          Shared storefront primitives rendered from packages/tokens in default, hover, focus,
          active, disabled, loading, error, and selected states.
        </p>
      </header>

      <section className={styles.section} aria-labelledby="ui-buttons">
        <h2 id="ui-buttons" className={styles.sectionTitle}>
          Button
        </h2>
        <div className={styles.panel}>
          <div className={styles.row}>
            <Button variant="primary">Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive" iconLeft={<Trash2 size={16} aria-hidden="true" />}>
              Delete
            </Button>
          </div>
          <div className={styles.row}>
            <Button variant="primary" size="sm">
              Small
            </Button>
            <Button variant="primary" size="md">
              Medium
            </Button>
            <Button variant="primary" size="lg">
              Large
            </Button>
            <Button variant="secondary" selected>
              Selected
            </Button>
            <Button variant="primary" loading>
              Loading
            </Button>
            <Button variant="primary" disabled>
              Disabled
            </Button>
            <Button variant="secondary" error>
              Error
            </Button>
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-icon-buttons">
        <h2 id="ui-icon-buttons" className={styles.sectionTitle}>
          IconButton
        </h2>
        <div className={styles.panel}>
          <div className={styles.row}>
            <IconButton label="Cart with 3 items" variant="secondary" badgeCount={3}>
              <ShoppingBag size={18} aria-hidden="true" />
            </IconButton>
            <IconButton
              label="Toggle favorite"
              variant="secondary"
              selected={favSelected}
              onClick={() => setFavSelected((prev) => !prev)}
            >
              <Heart size={18} fill={favSelected ? "currentColor" : "none"} aria-hidden="true" />
            </IconButton>
            <IconButton label="Primary icon action" variant="primary">
              <SlidersHorizontal size={18} aria-hidden="true" />
            </IconButton>
            <IconButton label="Delete item" variant="destructive">
              <Trash2 size={18} aria-hidden="true" />
            </IconButton>
            <IconButton label="Loading icon action" variant="secondary" loading>
              <ShoppingBag size={18} aria-hidden="true" />
            </IconButton>
            <IconButton label="Disabled icon action" variant="secondary" disabled>
              <ShoppingBag size={18} aria-hidden="true" />
            </IconButton>
            <IconButton label="Error icon action" variant="secondary" error>
              <ShoppingBag size={18} aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-chips">
        <h2 id="ui-chips" className={styles.sectionTitle}>
          Chip
        </h2>
        <div className={styles.panel}>
          <div className={styles.row}>
            <Chip onClick={() => setSelectedChip((prev) => !prev)} selected={selectedChip} count={6}>
              Mugs
            </Chip>
            <Chip href="/shop/ornament" count={4}>
              Ornaments
            </Chip>
            <Chip disabled count={0}>
              Out of stock
            </Chip>
            <Chip error>Invalid filter</Chip>
            {chipVisible ? (
              <Chip
                onRemove={() => setChipVisible(false)}
                removeLabel="Remove Recipient: Mom filter"
              >
                Recipient: Mom
              </Chip>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setChipVisible(true)}>
                Restore removable chip
              </Button>
            )}
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-listbox">
        <h2 id="ui-listbox" className={styles.sectionTitle}>
          Listbox (replaces native select)
        </h2>
        <div className={styles.panel}>
          <div className={styles.row}>
            <Listbox
              label="Sort products"
              options={SORT_DEMO_OPTIONS}
              value={sortValue}
              onChange={setSortValue}
            />
            <Listbox
              label="Disabled listbox"
              options={SORT_DEMO_OPTIONS}
              value="featured"
              onChange={() => {}}
              disabled
            />
            <Listbox
              label="Loading listbox"
              options={SORT_DEMO_OPTIONS}
              value="featured"
              onChange={() => {}}
              loading
            />
            <Listbox
              label="Error listbox"
              options={SORT_DEMO_OPTIONS}
              value="featured"
              onChange={() => {}}
              error="Select a valid sort option."
            />
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-drawer">
        <h2 id="ui-drawer" className={styles.sectionTitle}>
          Drawer
        </h2>
        <div className={styles.panel}>
          <div className={styles.row}>
            <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
              Open demo drawer
            </Button>
          </div>
          <Drawer
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            title="Demo Filter Drawer"
            footer={
              <Button variant="primary" fullWidth onClick={() => setDrawerOpen(false)}>
                Done
              </Button>
            }
          >
            <p className={styles.note}>
              Press Escape or click outside to close this drawer. Focus returns to the trigger.
            </p>
          </Drawer>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-price-rating">
        <h2 id="ui-price-rating" className={styles.sectionTitle}>
          Price and Rating
        </h2>
        <div className={styles.panel}>
          <div className={styles.row}>
            <Price price={19.95} compareAt={24.95} />
            <Price price={29.95} />
            <Price price={79.0} freeShippingThreshold={75} size="lg" />
          </div>
          <div className={styles.row}>
            <Rating rating={4.8} count={23} showScore />
            <Rating rating={4.5} count={9} />
            <span className={styles.note}>
              Rating with no data renders nothing: [<Rating rating={null} count={0} />]
            </span>
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-cards">
        <h2 id="ui-cards" className={styles.sectionTitle}>
          ProductCard (badges, ratings, free shipping, hover image)
        </h2>
        <div className={styles.grid} data-testid="showcase-rated-cards">
          {DEMO_PRODUCTS_RATED_ROW.map((item) => (
            <ProductCard
              key={item.id}
              product={item}
              reserveRatingSlot
              freeShippingThreshold={75}
            />
          ))}
        </div>
        <h3 className={styles.sectionTitle}>
          ProductCard (unrated row, sample badge, no badge, long title, no estimate)
        </h3>
        <div className={styles.grid} data-testid="showcase-unrated-cards">
          {DEMO_PRODUCTS_UNRATED_ROW.map((item) => (
            <ProductCard
              key={item.id}
              product={item}
              reserveRatingSlot={false}
              freeShippingThreshold={75}
            />
          ))}
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-nav">
        <h2 id="ui-nav" className={styles.sectionTitle}>
          Breadcrumbs and Pagination
        </h2>
        <div className={styles.panel}>
          <Breadcrumbs
            items={[
              { label: "Home", href: "/" },
              { label: "Personalized gifts", href: "/shop/personalized-gifts" },
              { label: "Mugs" },
            ]}
          />
          <Pagination
            page={page}
            total={86}
            limit={limit}
            onPageChange={setPage}
            onLimitChange={(next) => {
              setLimit(next)
              setPage(1)
            }}
          />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-header-states" data-testid="showcase-header-states">
        <h2 id="ui-header-states" className={styles.sectionTitle}>
          Header, Mega Menu, Trending Chips, Search Suggestions, and Phone Drawer
        </h2>
        <div className={styles.panel}>
          <HeaderShowcase />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="ui-states">
        <h2 id="ui-states" className={styles.sectionTitle}>
          Skeleton, EmptyState, and ErrorState
        </h2>
        <div className={styles.skeletonGrid}>
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
        <EmptyState
          title="No gifts matched that filter"
          description="Try clearing a filter or exploring popular personalized designs."
        >
          <Button variant="secondary" onClick={() => setPage(1)}>
            Reset filters
          </Button>
        </EmptyState>
        <ErrorState
          title="Could not load catalog results"
          description="The search service did not respond in time. Wait a moment and try reloading the page."
          action={
            <Button variant="secondary" size="sm" onClick={() => setPage(1)}>
              Try again
            </Button>
          }
        />
      </section>

      <T12Showcase />
    </div>
  )
}

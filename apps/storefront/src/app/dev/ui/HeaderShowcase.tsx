"use client"

import dynamic from "next/dynamic"
import Link from "next/link"
import { useState } from "react"
import type { MegaMenuGroupData } from "@/lib/mega-menu"
import { Button } from "@/ui/Button"
import { Drawer } from "@/ui/Drawer"
import { StoreImage } from "@/ui/StoreImage"
import styles from "./HeaderShowcase.module.css"

const SearchBoxInteractive = dynamic(
  () => import("@/components/SearchBoxInteractive").then((m) => m.SearchBoxInteractive),
  { ssr: false }
)

const DEMO_MEGA_MENU_GROUPS: MegaMenuGroupData[] = [
  {
    name: "Personalized gifts",
    slug: "personalized-gifts",
    description: "Custom keepsakes personalized with names, dates, and messages.",
    allHref: "/shop/personalized-gifts",
    totalCount: 28,
    hasPanel: true,
    productTypes: [
      { type: "ornament", name: "Ornaments", href: "/shop/ornament", count: 8 },
      { type: "mug", name: "Mugs", href: "/shop/mug", count: 6 },
      { type: "plaque", name: "Plaques", href: "/shop/plaque", count: 4 },
      { type: "light", name: "Night Lights", href: "/shop/light", count: 4 },
      { type: "blanket", name: "Blankets", href: "/shop/blanket", count: 3 },
      { type: "sign", name: "Wooden Signs", href: "/shop/sign", count: 3 },
    ],
    secondaryHeading: "By recipient",
    secondaryFacet: "recipient",
    secondaryItems: [
      { slug: "mom", label: "Mom", href: "/shop/personalized-gifts?recipient=mom", count: 9 },
      { slug: "dad", label: "Dad", href: "/shop/personalized-gifts?recipient=dad", count: 7 },
      { slug: "family", label: "Family", href: "/shop/personalized-gifts?recipient=family", count: 11 },
      { slug: "couples", label: "Couples", href: "/shop/personalized-gifts?recipient=couples", count: 6 },
    ],
    featured: [
      {
        id: "demo-feat-1",
        handle: "wreath-ornament",
        label: "Family Name Wreath Ceramic Ornament",
        href: "/shop/ornament",
        image: "/img/ornament-wreath.jpg",
        price: 12.95,
      },
      {
        id: "demo-feat-2",
        handle: "bookmug-mug",
        label: "One More Chapter Book Lover Mug",
        href: "/shop/mug",
        image: "/img/bookmug-sales.jpg",
        price: 19.95,
      },
    ],
  },
  {
    name: "Home decor",
    slug: "home-decor",
    description: "Wall art and soft furnishings made to order.",
    allHref: "/shop/home-decor",
    totalCount: 6,
    hasPanel: true,
    productTypes: [
      { type: "canvas", name: "Canvas Prints", href: "/shop/canvas", count: 3 },
      { type: "pillow", name: "Pillows", href: "/shop/pillow", count: 3 },
    ],
    secondaryHeading: "By occasion",
    secondaryFacet: "occasion",
    secondaryItems: [
      { slug: "anniversary", label: "Anniversary", href: "/shop/home-decor?occasion=anniversary", count: 3 },
      { slug: "housewarming", label: "Housewarming", href: "/shop/home-decor?occasion=housewarming", count: 2 },
    ],
    featured: [
      {
        id: "demo-feat-3",
        handle: "anniv-canvas",
        label: "Years Together Olive Wreath Canvas",
        href: "/shop/canvas",
        image: "/img/anniv-sales.jpg",
        price: 39.95,
      },
    ],
  },
]

const DEMO_TRENDING_CHIPS = [
  { label: "Christmas ornaments", href: "/explore/christmas" },
  { label: "Mug for Mom", href: "/explore/mom" },
  { label: "Couple plaques", href: "/shop/plaque" },
  { label: "Night lights", href: "/shop/light" },
  { label: "Custom blankets", href: "/shop/blanket" },
]

export function HeaderShowcase() {
  const [phoneNavDrawerOpen, setPhoneNavDrawerOpen] = useState(false)

  return (
    <div className={styles.stack}>
      <p className={styles.note}>Trending chips strip (horizontal scroll on phones):</p>
      <div className={styles.trendingRow}>
        <span className={styles.trendingLabel}>Trending:</span>
        {DEMO_TRENDING_CHIPS.map((chip) => (
          <Link key={chip.label} href={chip.href} className={styles.trendingChip}>
            {chip.label}
          </Link>
        ))}
      </div>

      <p className={styles.note}>Search focused with live suggestions open:</p>
      <div className={styles.searchStage}>
        <SearchBoxInteractive
          trendingTerms={["mug for mom", "family ornament", "couple plaque", "night light"]}
          autoOpen
          autoFocus={false}
        />
      </div>

      <p className={styles.note}>
        Desktop mega menu open state (full outline trigger and 4-column panel):
      </p>
      <div className={styles.megaStage}>
        <div className={styles.megaBar}>
          <span className={`${styles.trigger} ${styles.triggerOpen}`}>Personalized gifts</span>
          <span className={styles.trigger}>Apparel</span>
          <span className={styles.trigger}>Home decor</span>
        </div>
        <div className={styles.megaCols}>
          <div>
            <h3 className={styles.colHeading}>Product types</h3>
            <ul className={styles.listTwoCol}>
              <li>
                <Link href={DEMO_MEGA_MENU_GROUPS[0].allHref} className={styles.linkItem}>
                  <span>All {DEMO_MEGA_MENU_GROUPS[0].name}</span>
                  <span aria-hidden="true">({DEMO_MEGA_MENU_GROUPS[0].totalCount})</span>
                </Link>
              </li>
              {DEMO_MEGA_MENU_GROUPS[0].productTypes.map((t) => (
                <li key={t.type}>
                  <Link href={t.href} className={styles.linkItem}>
                    <span>{t.name}</span>
                    <span aria-hidden="true">({t.count})</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className={styles.colHeading}>{DEMO_MEGA_MENU_GROUPS[0].secondaryHeading}</h3>
            <ul className={styles.listOneCol}>
              {DEMO_MEGA_MENU_GROUPS[0].secondaryItems.map((f) => (
                <li key={f.slug}>
                  <Link href={f.href} className={styles.linkItem}>
                    <span>{f.label}</span>
                    <span aria-hidden="true">({f.count})</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className={styles.colHeading}>Featured</h3>
            <div className={styles.featuredGrid}>
              {DEMO_MEGA_MENU_GROUPS[0].featured.map((tile) => (
                <Link key={tile.id} href={tile.href} className={styles.featuredCard}>
                  <StoreImage
                    src={tile.image}
                    alt={tile.label}
                    width={180}
                    height={180}
                    className={styles.featuredImg}
                  />
                  <span className={styles.featuredLabel}>{tile.label}</span>
                </Link>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className={styles.row}>
        <Button variant="secondary" onClick={() => setPhoneNavDrawerOpen(true)}>
          Open phone menu drawer
        </Button>
      </div>
      {phoneNavDrawerOpen && (
        <Drawer
          open={phoneNavDrawerOpen}
          onClose={() => setPhoneNavDrawerOpen(false)}
          title="Shop categories"
          side="left"
          footer={
            <div className={styles.row}>
              <Link href="/track-order" className={styles.trendingChip}>
                Track order
              </Link>
              <Link href="/create" className={styles.trendingChip}>
                Create your own
              </Link>
            </div>
          }
        >
          <div className={styles.stack}>
            <div className={styles.featuredGrid}>
              {DEMO_MEGA_MENU_GROUPS[0].featured.map((tile) => (
                <Link
                  key={tile.id}
                  href={tile.href}
                  className={styles.featuredCard}
                  onClick={() => setPhoneNavDrawerOpen(false)}
                >
                  <StoreImage
                    src={tile.image}
                    alt={tile.label}
                    width={140}
                    height={140}
                    className={styles.featuredImg}
                  />
                  <span className={styles.featuredLabel}>{tile.label}</span>
                </Link>
              ))}
            </div>
            <ul className={styles.listOneCol}>
              {DEMO_MEGA_MENU_GROUPS[0].productTypes.map((t) => (
                <li key={t.type}>
                  <Link
                    href={t.href}
                    className={styles.linkItem}
                    onClick={() => setPhoneNavDrawerOpen(false)}
                  >
                    <span>{t.name}</span>
                    <span aria-hidden="true">({t.count})</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </Drawer>
      )}
    </div>
  )
}

import { Info } from "lucide-react"
import Link from "next/link"
import { Fragment } from "react"
import { JsonLd } from "@/components/JsonLd"
import { buildBreadcrumbListJsonLd } from "@/lib/jsonld"
import { getStoreOrigin } from "@/lib/search"
import type { InlineToken, ParsedStaticPage } from "@/lib/static-pages"
import { Breadcrumbs, LinkButton } from "@/ui"
import styles from "./StaticPageView.module.css"

function renderInlineTokens(tokens: InlineToken[], keyPrefix: string) {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (token.type === "strong") {
      return <strong key={key}>{token.value}</strong>
    }
    if (token.type === "link") {
      if (token.href.startsWith("/")) {
        return (
          <Link key={key} href={token.href} className={styles.inlineLink}>
            {token.label}
          </Link>
        )
      }
      return (
        <a key={key} href={token.href} className={styles.inlineLink} rel="noreferrer">
          {token.label}
        </a>
      )
    }
    return <Fragment key={key}>{token.value}</Fragment>
  })
}

export interface StaticPageViewProps {
  page: ParsedStaticPage
}

export function StaticPageView({ page }: StaticPageViewProps) {
  const showDraftNotice = page.isDraft && process.env.NODE_ENV !== "production"
  const breadcrumbs = [{ label: "Home", href: "/" }, { label: page.title }]
  const origin = getStoreOrigin()

  return (
    <article className={styles.page}>
      <JsonLd data={buildBreadcrumbListJsonLd(breadcrumbs, origin, `/${page.slug}`)} />
      <Breadcrumbs items={breadcrumbs} />

      {showDraftNotice && (
        <aside
          className={styles.draftBanner}
          role="note"
          data-testid="static-page-draft-notice"
        >
          <Info size={18} className={styles.draftIcon} aria-hidden="true" />
          <span>{page.draftNotice || "DRAFT: needs owner review"} (visible in development only)</span>
        </aside>
      )}

      <header className={styles.header}>
        <h1 className={styles.heading}>{page.title}</h1>
      </header>

      <div className={styles.prose}>
        {page.blocks.map((block, idx) => {
          if (block.type === "h2") {
            return (
              <h2 key={idx} className={styles.h2}>
                {block.text}
              </h2>
            )
          }
          if (block.type === "h3") {
            return (
              <h3 key={idx} className={styles.h3}>
                {block.text}
              </h3>
            )
          }
          if (block.type === "ul") {
            return (
              <ul key={idx} className={styles.list}>
                {block.items.map((itemTokens, itemIdx) => (
                  <li key={itemIdx}>{renderInlineTokens(itemTokens, `li-${idx}-${itemIdx}`)}</li>
                ))}
              </ul>
            )
          }
          return (
            <p key={idx} className={styles.paragraph}>
              {renderInlineTokens(block.tokens, `p-${idx}`)}
            </p>
          )
        })}
      </div>

      <div className={styles.actions}>
        <LinkButton href="/shop/ornament" variant="primary" size="md">
          Continue shopping
        </LinkButton>
        <LinkButton href="/track-order" variant="secondary" size="md">
          Track an order
        </LinkButton>
      </div>
    </article>
  )
}

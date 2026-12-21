import type { ReactNode } from "react"
import type { FooterLinkGroup, TrustItem } from "@/lib/site-data"
import { NewsletterForm } from "./NewsletterForm"
import { FooterNewsletterSlot } from "./SiteFooterInteractive"
import { TrustIcon } from "./TrustIcon"
import styles from "./SiteFooter.module.css"

export interface SiteFooterProps {
  storeName: string
  groups: FooterLinkGroup[]
  paymentMarks: string[]
  trustItems?: TrustItem[]
  currencyCode?: string
  regionName?: string
  regionSlot?: ReactNode
  showDemoDataPill?: boolean
}

export function SiteFooter({
  storeName,
  groups,
  paymentMarks,
  trustItems = [],
  currencyCode = "USD",
  regionName = "United States",
  regionSlot = null,
  showDemoDataPill = false,
}: SiteFooterProps) {
  const visibleTrust = trustItems.slice(0, 3)

  return (
    <footer className={styles.footer} data-testid="site-footer">
      <div className={styles.inner}>
        {visibleTrust.length > 0 && (
          <ul className={styles.trustRow} aria-label="Shop guarantees" data-testid="footer-trust-row">
            {visibleTrust.map((item, idx) => (
              <li key={`${item.lead}-${idx}`} className={styles.trustItem}>
                <span className={styles.trustIconWrap} aria-hidden="true">
                  <TrustIcon icon={item.icon} size={18} className={styles.trustIcon} />
                </span>
                <span className={styles.trustCopy}>
                  <strong className={styles.trustLead}>{item.lead}</strong>
                  {item.detail ? <span className={styles.trustDetail}> {item.detail}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        )}

        <div className={styles.topGrid}>
          <FooterNewsletterSlot>
            <div className={styles.newsletterBlock} data-testid="footer-newsletter">
              <p className={styles.brandName}>{storeName}</p>
              <p className={styles.newsletterCopy}>
                Get seasonal cut-off reminders and fresh personalized gift designs by email. Unsubscribe
                any time.
              </p>
              <NewsletterForm />
            </div>
          </FooterNewsletterSlot>

          <div className={styles.groupsGrid}>
            {groups.map((group, idx) => (
              <div key={group.heading} className={styles.group}>
                <details
                  className={styles.groupDetails}
                  data-footer-group="1"
                  data-testid={`footer-details-${idx}`}
                >
                  <summary
                    className={styles.groupAccordionBtn}
                    data-testid={`footer-accordion-${idx}`}
                  >
                    <span>{group.heading}</span>
                    <svg
                      width={16}
                      height={16}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className={styles.groupChevron}
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </summary>
                  <ul className={`${styles.linkList} ${styles.groupPanelMobile}`}>
                    {group.links.map((item) => (
                      <li key={`${group.heading}-${item.label}`}>
                        <a href={item.href} className={styles.footerLink}>
                          {item.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            ))}
          </div>
        </div>

        <div className={styles.bottomBar}>
          <div className={styles.legalRow}>
            <p className={styles.legal}>
              {storeName}. Prices shown in {regionName} {currencyCode.toUpperCase()}.
            </p>
            {regionSlot ?? (
              <span className={styles.legal} data-testid="region-display-footer">
                {regionName} ({currencyCode.toUpperCase()})
              </span>
            )}
            <a href="/track-order" className={styles.bottomTrackLink}>
              Track order
            </a>
            {showDemoDataPill && (
              <span className={styles.demoPill} data-testid="demo-data-pill">
                Demo data
              </span>
            )}
          </div>
          <ul className={styles.payments} aria-label="Accepted payment methods">
            {paymentMarks.map((mark) => (
              <li key={mark} className={styles.paymentMark}>
                {mark}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </footer>
  )
}

import { resolveStageBaseImage } from "@pod-store/personalizer"
import { Camera, Check } from "lucide-react"
import Link from "next/link"
import { DeliveryEstimateStatic } from "@/components/product/DeliveryEstimateStatic"
import { ProductPageClient } from "@/components/product/ProductPageClient"
import { StagePlaceholder } from "@/components/product/StagePlaceholder"
import {
  createStudioHref,
  type CreateStudioSelection,
  type CreateStudioType,
} from "@/lib/create-studio"
import { formatPriceUsd, productHref } from "@/lib/filters"
import { fetchProductDetail } from "@/lib/product"
import { toClientProductDetail } from "@/lib/product-client-detail"
import { resolveShopperRegion } from "@/lib/shopper-region"
import { getCatalogSiteData, getFreeShippingThresholdUsd } from "@/lib/site-data"
import { EmptyState, LinkButton, StoreImage } from "@/ui"
import styles from "./CreateStudio.module.css"

/** The whole job on one page: pick a product, pick a design or your own photo, fill it in, buy. */
export async function CreateStudio({
  types,
  selection,
}: {
  types: CreateStudioType[]
  selection: CreateStudioSelection
}) {
  const { type, design } = selection
  const shopper = await resolveShopperRegion()
  const res = await fetchProductDetail(design.handle, shopper)
  const detail = res.ok ? res.data : null
  const { site } = getCatalogSiteData()

  const firstOptions = detail?.product.variants.find((v) => v.available)?.options ?? {}
  const stageImage = detail
    ? resolveStageBaseImage(
        detail.template.personaliser_config ?? { fields: [] },
        {},
        firstOptions,
        detail.product.thumbnail
      ) || detail.product.thumbnail
    : null

  return (
    <div className={styles.studio} data-testid="create-studio">
      <section className={styles.step} aria-labelledby="studio-step-product">
        <h2 id="studio-step-product" className={styles.stepTitle}>
          1. Pick a product
        </h2>
        <ul className={styles.typeList} data-testid="studio-types">
          {types.map((t) => (
            <li key={t.type}>
              <Link
                href={createStudioHref(t.type)}
                scroll={false}
                prefetch={false}
                className={styles.typeLink}
                aria-current={t.type === type.type ? "true" : undefined}
              >
                {t.name}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.step} aria-labelledby="studio-step-design">
        <h2 id="studio-step-design" className={styles.stepTitle}>
          2. Pick a starting point
        </h2>
        <ul className={styles.designList} data-testid="studio-designs">
          {type.hits.map((hit) => {
            const selected = hit.handle === design.handle
            return (
              <li key={hit.id}>
                <Link
                  href={createStudioHref(type.type, hit.handle)}
                  scroll={false}
                  prefetch={false}
                  className={styles.designLink}
                  aria-current={selected ? "true" : undefined}
                  data-testid="studio-design"
                >
                  <span className={styles.designMedia}>
                    <StoreImage
                      src={hit.thumbnail as string}
                      alt=""
                      width={200}
                      height={200}
                      sizes="(max-width: 767px) 40vw, 180px"
                      className={styles.designImage}
                    />
                    {selected && (
                      <span className={styles.selectedMark}>
                        <Check size={16} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                  <span className={styles.designName}>{hit.title}</span>
                  <span className={styles.designMeta}>
                    {hit.accepts_photo && (
                      <span className={styles.photoTag}>
                        <Camera size={14} aria-hidden="true" />
                        Add your photo
                      </span>
                    )}
                    <span>From {formatPriceUsd(hit.price_min)}</span>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      </section>

      <section className={styles.step} aria-labelledby="studio-step-edit">
        <h2 id="studio-step-edit" className={styles.stepTitle}>
          3. Make it yours
        </h2>
        {design.accepts_photo && (
          <p className={styles.note}>
            Upload only photos you have the right to use. We look at every photo before it is
            printed.
          </p>
        )}
        {detail ? (
          <>
            <ProductPageClient
              key={detail.product.id}
              detail={toClientProductDetail(detail)}
              titleLevel={3}
              returnsStatement={site.returnsStatement?.text ?? null}
              deliveryOnTimeShare={site.delivery?.onTimeShare ?? null}
              freeShippingThreshold={getFreeShippingThresholdUsd()}
              stagePlaceholder={
                stageImage ? <StagePlaceholder key="stage" src={stageImage} alt={detail.product.title} /> : null
              }
              deliveryEstimateSlot={
                <DeliveryEstimateStatic
                  estimate={
                    (detail.product.variants.find((v) => v.available) ?? detail.product.variants[0])
                      ?.delivery_estimate ?? detail.delivery_estimate
                  }
                  returnsEligibilityLine={
                    site.returnsPolicy?.eligibilityLine ?? site.returnsStatement?.text ?? null
                  }
                  onTimeShare={site.delivery?.onTimeShare ?? null}
                />
              }
            />
            <p className={styles.note}>
              <Link
                href={productHref({ id: detail.product.id, handle: detail.product.handle })}
                className={styles.detailLink}
              >
                See materials, reviews and full details
              </Link>
            </p>
          </>
        ) : (
          <EmptyState
            title="This design could not be loaded"
            description="Pick another starting point above, or try again in a minute."
          >
            <LinkButton href={createStudioHref(type.type, design.handle)} variant="primary" size="md">
              Try again
            </LinkButton>
          </EmptyState>
        )}
      </section>
    </div>
  )
}

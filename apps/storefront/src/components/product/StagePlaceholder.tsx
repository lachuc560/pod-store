import { StoreImage } from "@/ui/StoreImage"
import styles from "./ProductPageServer.module.css"

/** Holds the place of the live preview until the personalizer has loaded. */
export function StagePlaceholder({ src, alt }: { src: string; alt: string }) {
  return (
    <div className={styles.pzStageShell} aria-hidden="true">
      <div className={styles.pzStageLabelRow}>
        <span className={styles.pzStageLabel}>Live preview</span>
        <span className={styles.pzStageModeTag}>Example</span>
      </div>
      <div className={styles.pzStageBox}>
        <StoreImage
          src={
            /^\/img\/.+\.(?:jpe?g|png|webp)$/i.test(src) && !src.includes("?") ? `${src}?w=240` : src
          }
          alt={alt}
          width={240}
          height={240}
          priority
          className={styles.pzStageImg}
        />
      </div>
      <p className={styles.pzStageHint}>Live preview updates as you customize</p>
    </div>
  )
}

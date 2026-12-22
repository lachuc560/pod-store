import assert from "node:assert/strict"
import { resolve, dirname } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { auditMerchizeReadiness, formatOnboardingSkuTemplateCsv } from "../merchize-audit.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")

test("auditMerchizeReadiness reports exact 4a onboarding gaps without mutating data", () => {
  const report = auditMerchizeReadiness(ROOT)

  assert.equal(report.total_templates, 14)
  assert.equal(report.unverified_api_fields, 14)
  assert.equal(report.merchize_csv_rows, 133)
  assert.equal(report.merchize_placeholder_rows, 133)
  assert.deepEqual(
    report.templates_missing_per_size_print_area.sort(),
    ["hoodie", "keychain", "mug", "sweatshirt", "tshirt", "tumbler"]
  )
  assert.ok(report.canvas_ratio_mismatches.length >= 4)

  const csv = formatOnboardingSkuTemplateCsv(report.onboarding_csv_rows.slice(0, 2))
  assert.match(csv, /^template,option_values,current_placeholder_sku,real_merchize_sku/)
  assert.match(csv, /MZ-BLANKET-30X40IN/)
})

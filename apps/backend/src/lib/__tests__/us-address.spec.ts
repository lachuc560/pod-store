import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { validateContactAddressInput } from "../checkout-helpers"
import {
  collapseSpaces,
  isUsZipValidForState,
  normalizeUsStateCode,
  normalizeUsZip,
  US_STATE_LABELS,
  US_STATE_ZIP_RANGES,
  validateUsCity,
  validateUsPhone,
  validateUsStreetAddress,
  validateUsZipForState,
} from "../us-address"

describe("US address validation and normalization (7.9)", () => {
  it("covers all 50 states plus DC in both labels and ZIP range tables", () => {
    expect(Object.keys(US_STATE_LABELS)).toHaveLength(51)
    expect(Object.keys(US_STATE_ZIP_RANGES)).toHaveLength(51)
  })

  it("normalizes state codes, full names, and ZIP+4 spacing", () => {
    expect(normalizeUsStateCode("tx")).toBe("TX")
    expect(normalizeUsStateCode("US-ca")).toBe("CA")
    expect(normalizeUsStateCode(" Texas ")).toBe("TX")
    expect(normalizeUsStateCode("District of Columbia")).toBe("DC")
    expect(normalizeUsStateCode("ZZ")).toBeNull()

    expect(normalizeUsZip(" 78701 1234 ")).toBe("78701-1234")
    expect(collapseSpaces("  742   Evergreen   Ter  ")).toBe("742 Evergreen Ter")
  })

  it("matches ZIP prefixes against states including special USPS ranges", () => {
    expect(isUsZipValidForState("78701", "TX")).toBe(true)
    expect(isUsZipValidForState("73301", "TX")).toBe(true)
    expect(isUsZipValidForState("88501", "TX")).toBe(true)
    expect(isUsZipValidForState("00501", "NY")).toBe(true)
    expect(isUsZipValidForState("06390", "NY")).toBe(true)
    expect(isUsZipValidForState("20001", "DC")).toBe(true)
    expect(isUsZipValidForState("20101", "VA")).toBe(true)
    expect(isUsZipValidForState("99501", "AK")).toBe(true)

    expect(isUsZipValidForState("00000", "NY")).toBe(false)
    expect(isUsZipValidForState("90210", "TX")).toBe(false)
    expect(validateUsZipForState("90210", "TX")).toMatch(/does not match Texas/)
  })

  it("rejects incomplete street addresses, APO/FPO/DPO military cities, and invalid US phones", () => {
    expect(validateUsStreetAddress("Main Street")).toMatch(/street number/)
    expect(validateUsStreetAddress("742 Evergreen Terrace")).toBeNull()

    expect(validateUsCity("APO")).toMatch(/APO, FPO, or DPO/)
    expect(validateUsCity("12345")).toMatch(/valid US city/)
    expect(validateUsCity("St. Louis")).toBeNull()

    expect(validateUsPhone("")).toBeNull()
    expect(validateUsPhone("(512) 555-0199")).toBeNull()
    expect(validateUsPhone("+1 512 555 0199")).toBeNull()
    expect(validateUsPhone("12345")).toMatch(/10-digit US phone/)
  })

  it("integrates with validateContactAddressInput for both valid and invalid US payloads", () => {
    const mismatch = validateContactAddressInput({
      email: "buyer@example.com",
      shipping_address: {
        first_name: "Jamie",
        last_name: "Rivera",
        address_1: "Main Street",
        city: "APO",
        province: "Texas",
        postal_code: "90210",
        phone: "123",
      },
    })
    expect(mismatch.valid).toBe(false)
    expect(mismatch.errors.address_1).toBeTruthy()
    expect(mismatch.errors.city).toMatch(/APO/)
    expect(mismatch.errors.postal_code).toMatch(/Texas/)
    expect(mismatch.errors.phone).toBeTruthy()

    const ok = validateContactAddressInput({
      email: "buyer@example.com",
      shipping_address: {
        first_name: " Jamie ",
        last_name: " Rivera ",
        address_1: " 742   Evergreen Ter ",
        city: " Austin ",
        province: "Texas",
        postal_code: "78701 1234",
        phone: "(512) 555-0199",
      },
    })
    expect(ok.valid).toBe(true)
    expect(ok.normalized?.shipping_address).toMatchObject({
      address_1: "742 Evergreen Ter",
      city: "Austin",
      province: "us-tx",
      postal_code: "78701-1234",
    })
  })

  it("accepts real addresses that look unusual", () => {
    for (const city of ["O\u2019Fallon", "Coeur d\u2019Alene", "Ca\u00F1on City", "Can\u0303on City"]) {
      expect(validateUsCity(city), city).toBeNull()
    }
    expect(validateUsStreetAddress("One Microsoft Way")).toBeNull()
    expect(validateUsZipForState("83414", "WY")).toBeNull()
    expect(validateUsZipForState("73960", "TX")).toBeNull()
    for (const phone of ["512-555-0199 ext 4", "(512) 555-0199 x12", "+1 512 555 0199 #7"]) {
      expect(validateUsPhone(phone), phone).toBeNull()
    }

    expect(validateUsStreetAddress("Onedin Street")).toMatch(/street number/)
    expect(validateUsPhone("ext 4")).toMatch(/10-digit/)
    expect(validateUsPhone("555-0199 ext 4")).toMatch(/10-digit/)
  })

  it("sends the supplier a plain apostrophe in the city", () => {
    const res = validateContactAddressInput({
      email: "buyer@example.com",
      shipping_address: {
        first_name: "Jamie", last_name: "Rivera", address_1: "100 N Main St",
        city: "O\u2019Fallon", province: "MO", postal_code: "63366",
      },
    })
    expect(res.normalized?.shipping_address.city).toBe("O'Fallon")
  })

  it("is the same file in the storefront, so both sides give the same answer", () => {
    const read = (p: string) => readFileSync(join(__dirname, "../../../../..", p), "utf8")
    expect(read("apps/storefront/src/lib/us-address.ts")).toBe(read("apps/backend/src/lib/us-address.ts"))
  })
})

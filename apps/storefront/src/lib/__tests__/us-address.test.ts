import { describe, expect, it } from "vitest"
import {
  isUsZipValidForState,
  normalizeUsStateCode,
  normalizeUsZip,
  validateUsCity,
  validateUsPhone,
  validateUsStreetAddress,
  validateUsZipForState,
} from "../us-address"

describe("storefront US address validation (7.9)", () => {
  it("normalizes state and ZIP+4 and checks ZIP-to-state range", () => {
    expect(normalizeUsStateCode("Texas")).toBe("TX")
    expect(normalizeUsZip("99501 1000")).toBe("99501-1000")
    expect(isUsZipValidForState("99501", "AK")).toBe(true)
    expect(isUsZipValidForState("78701", "AK")).toBe(false)
    expect(validateUsZipForState("78701", "AK")).toMatch(/Alaska/)
    expect(validateUsZipForState("00000", "NY")).toMatch(/valid 5-digit/)
  })

  it("validates street address, city (blocking APO/FPO/DPO), and optional US phone", () => {
    expect(validateUsStreetAddress("Oak Ave")).toMatch(/street number/)
    expect(validateUsStreetAddress("420 Oak Avenue")).toBeNull()
    expect(validateUsCity("FPO")).toMatch(/APO, FPO, or DPO/)
    expect(validateUsCity("Anchorage")).toBeNull()
    expect(validateUsPhone("")).toBeNull()
    expect(validateUsPhone("907-555-0100")).toBeNull()
    expect(validateUsPhone("999")).toMatch(/10-digit/)
  })
})

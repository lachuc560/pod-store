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
})

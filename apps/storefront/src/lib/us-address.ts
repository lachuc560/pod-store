export const US_STATE_LABELS: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  DC: "District of Columbia",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
}

/**
 * Official USPS 5-digit ZIP ranges per state + DC, including non-contiguous IRS/military/boundary ranges
 * (e.g. 00501/06390 NY, 83414 WY, 73960 TX, 05501 MA, 20100 VA, 20000-20599/56900 DC, 39800 GA, 73301/88500 TX, 75502 AR).
 */
export const US_STATE_ZIP_RANGES: Record<string, ReadonlyArray<readonly [number, number]>> = {
  AL: [[35000, 36999]],
  AK: [[99500, 99999]],
  AZ: [[85000, 86599]],
  AR: [[71600, 72999], [75502, 75502]],
  CA: [[90000, 96199]],
  CO: [[80000, 81699]],
  CT: [[6000, 6389], [6391, 6999]],
  DE: [[19700, 19999]],
  DC: [[20000, 20099], [20200, 20599], [56900, 56999]],
  FL: [[32000, 34999]],
  GA: [[30000, 31999], [39800, 39999]],
  HI: [[96700, 96899]],
  ID: [[83200, 83899]],
  IL: [[60000, 62999]],
  IN: [[46000, 47999]],
  IA: [[50000, 52899]],
  KS: [[66000, 67999]],
  KY: [[40000, 42799]],
  LA: [[70000, 71499]],
  ME: [[3900, 4999]],
  MD: [[20600, 21999]],
  MA: [[1000, 2799], [5501, 5544]],
  MI: [[48000, 49999]],
  MN: [[55000, 56799]],
  MS: [[38600, 39799]],
  MO: [[63000, 65899]],
  MT: [[59000, 59999]],
  NE: [[68000, 69399]],
  NV: [[88900, 89899]],
  NH: [[3000, 3899]],
  NJ: [[7000, 8999]],
  NM: [[87000, 88499]],
  NY: [[501, 544], [6390, 6390], [10000, 14999]],
  NC: [[27000, 28999]],
  ND: [[58000, 58899]],
  OH: [[43000, 45999]],
  OK: [[73000, 73199], [73400, 74999]],
  OR: [[97000, 97999]],
  PA: [[15000, 19699]],
  RI: [[2800, 2999]],
  SC: [[29000, 29999]],
  SD: [[57000, 57799]],
  TN: [[37000, 38599]],
  TX: [[73301, 73344], [73960, 73960], [75000, 79999], [88500, 88599]],
  UT: [[84000, 84799]],
  VT: [[5000, 5499], [5600, 5999]],
  VA: [[20100, 20199], [22000, 24699]],
  WA: [[98000, 99499]],
  WV: [[24700, 26899]],
  WI: [[53000, 54999]],
  WY: [[82000, 83199], [83414, 83414]],
}

const STATE_NAME_TO_CODE = new Map<string, string>(
  Object.entries(US_STATE_LABELS).map(([code, name]) => [name.toLowerCase(), code])
)

const US_POSTAL_RE = /^\d{5}(-\d{4})?$/
const MILITARY_CITY_RE = /^(apo|fpo|dpo)$/i
/** "One Microsoft Way" is a real address with no digit in it. */
const SPELLED_STREET_NUMBER_RE =
  /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i
const PHONE_EXTENSION_RE = /\s*(?:extension|ext\.?|x|#)\s*\d{1,6}$/i

export function collapseSpaces(value: string): string {
  return value.trim().replace(/\s+/g, " ")
}

/** Phone keyboards turn the apostrophe in "O'Fallon" into a curly one. */
export function normalizeUsCity(raw: string): string {
  return collapseSpaces(raw).normalize("NFC").replace(/[\u2018\u2019\u02BC\u0060\u00B4]/g, "'")
}

export function normalizeUsStateCode(raw: string): string | null {
  const cleaned = collapseSpaces(raw)
  if (!cleaned) return null
  const upper = cleaned.toUpperCase()
  const code = upper.startsWith("US-") ? upper.slice(3) : upper
  if (code in US_STATE_LABELS) return code
  return STATE_NAME_TO_CODE.get(cleaned.toLowerCase()) ?? null
}

export function normalizeUsZip(raw: string): string {
  const trimmed = raw.trim()
  const spacedPlus4 = /^(\d{5})\s+(\d{4})$/.exec(trimmed)
  if (spacedPlus4) return `${spacedPlus4[1]}-${spacedPlus4[2]}`
  return trimmed
}

export function isUsZipValidForState(zip: string, stateCode: string): boolean {
  const normalized = normalizeUsZip(zip)
  if (!US_POSTAL_RE.test(normalized)) return false
  const zip5Str = normalized.slice(0, 5)
  if (zip5Str === "00000") return false
  const ranges = US_STATE_ZIP_RANGES[stateCode]
  if (!ranges) return false
  const zip5 = Number(zip5Str)
  return ranges.some(([min, max]) => zip5 >= min && zip5 <= max)
}

export function validateUsStreetAddress(raw: string): string | null {
  const val = collapseSpaces(raw)
  if (!val) return "Enter a street address."
  if (val.length > 120) return "Street address is too long."
  if (/[\x00-\x1f\x7f]/.test(val)) {
    return "Enter a street number and street name (e.g. 742 Evergreen Terrace)."
  }
  const hasNumber = /\d/.test(val) || SPELLED_STREET_NUMBER_RE.test(val)
  if (!hasNumber || !/[a-zA-Z]{2,}/.test(val)) {
    return "Enter a street number and street name (e.g. 742 Evergreen Terrace)."
  }
  return null
}

export function validateUsCity(raw: string): string | null {
  const val = normalizeUsCity(raw)
  if (!val) return "Enter a city."
  if (val.length > 80) return "City name is too long."
  if (MILITARY_CITY_RE.test(val)) {
    return "We cannot ship to APO, FPO, or DPO military addresses yet. Enter a US street address."
  }
  if (!/^\p{Script=Latin}[\p{Script=Latin} .'-]*$/u.test(val) || (val.match(/\p{Script=Latin}/gu)?.length ?? 0) < 2) {
    return "Enter a valid US city name."
  }
  return null
}

export function validateUsPhone(raw: string): string | null {
  const val = raw.trim().replace(PHONE_EXTENSION_RE, "")
  if (!raw.trim()) return null
  if (/[^0-9+\-().\s]/.test(val)) {
    return "Enter a 10-digit US phone number, or leave this blank."
  }
  const digits = val.replace(/\D/g, "")
  if (digits.length === 10) return null
  if (digits.length === 11 && digits.startsWith("1")) return null
  return "Enter a 10-digit US phone number, or leave this blank."
}

export function validateUsZipForState(rawZip: string, stateCode: string | null): string | null {
  const zip = normalizeUsZip(rawZip)
  if (!zip) return "Enter a ZIP code."
  if (!US_POSTAL_RE.test(zip) || zip.slice(0, 5) === "00000") {
    return "Enter a valid 5-digit US ZIP code (e.g. 78701)."
  }
  if (stateCode && stateCode in US_STATE_LABELS && !isUsZipValidForState(zip, stateCode)) {
    return `ZIP code ${zip.slice(0, 5)} does not match ${US_STATE_LABELS[stateCode]}. Check your state or ZIP code.`
  }
  return null
}

import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { computeConfigFingerprint, type PersonaliserConfig } from "@pod-store/personalizer"
import { describe, expect, it } from "vitest"
import { POD_MODULE } from "../../../modules/pod"
import { validateAndSnapshotPersonalisation } from "../validate-personalisation"

const ORNAMENT_CONFIG: PersonaliserConfig = {
  title: "Make it yours",
  templateHandle: "ornament",
  templateVersion: 1,
  fields: [
    {
      id: "name",
      type: "text",
      label: "Family name",
      max: 14,
      required: true,
    },
    {
      id: "font",
      type: "list",
      label: "Lettering",
      options: [
        { label: "Script", value: "script" },
        { label: "Classic serif", value: "serif" },
      ],
    },
  ],
}

const PHOTO_STRICT_CONFIG: PersonaliserConfig = {
  title: "Photo mug",
  templateHandle: "photo-mug",
  templateVersion: 1,
  fields: [
    {
      id: "photo",
      type: "photo",
      label: "Family photo",
      required: true,
      minPx: 800,
      allowLowResolution: false,
    },
  ],
}

const PHOTO_WARN_CONFIG: PersonaliserConfig = {
  title: "Photo mug warn",
  templateHandle: "photo-mug-warn",
  templateVersion: 1,
  fields: [
    {
      id: "photo",
      type: "photo",
      label: "Family photo",
      required: true,
      minPx: 800,
      allowLowResolution: true,
    },
  ],
}

const PLAIN_HOODIE_CONFIG: PersonaliserConfig = {
  title: "Make it yours",
  fields: [],
}

function makeContainer(
  variantMap: Record<string, Record<string, unknown>>,
  uploadsMap: Record<
    string,
    {
      id: string
      owner_token: string
      width: number
      height: number
      attached_cart_id: string | null
    }
  > = {}
) {
  const snapshots: Array<Record<string, unknown>> = []
  const attached: Array<{ id: string; attached_cart_id: string }> = []

  const podService = {
    async listPodUploads(filter: { id?: string }) {
      const id = filter?.id
      return id && uploadsMap[id] ? [uploadsMap[id]] : []
    },
    async updatePodUploads(patch: { id: string; attached_cart_id: string }) {
      attached.push(patch)
      if (uploadsMap[patch.id]) {
        uploadsMap[patch.id].attached_cart_id = patch.attached_cart_id
      }
      return uploadsMap[patch.id]
    },
    async selectSupplySource() {
      return {
        id: "podsrc_1",
        supplier_code: "merchize",
        supplier_sku: "ORN-1",
        ship_from_country: "US",
      }
    },
    async createPersonalisationSnapshots(row: Record<string, unknown>) {
      const created = { id: `podsnap_${snapshots.length + 1}`, ...row }
      snapshots.push(created)
      return created
    },
    async listPersonalisationSnapshots(filter: { id?: string }) {
      return snapshots.filter((s) => s.id === filter?.id)
    },
  }

  return {
    snapshots,
    attached,
    container: {
      resolve(key: string) {
        if (key === ContainerRegistrationKeys.QUERY) {
          return {
            async graph(args: { filters?: { id?: string } }) {
              const id = args.filters?.id
              return { data: id && variantMap[id] ? [variantMap[id]] : [] }
            },
          }
        }
        if (key === POD_MODULE) {
          return podService
        }
        throw new Error(`Unexpected key ${key}`)
      },
    },
  }
}

describe("validateAndSnapshotPersonalisation", () => {
  const OWNER_A = "a".repeat(64)
  const OWNER_B = "b".repeat(64)

  const variants = {
    var_ornament: {
      id: "var_ornament",
      options: [{ value: "Ceramic", option: { title: "Style" } }],
      product: {
        id: "prod_wreath",
        handle: "wreath-ornament",
        pod_template: {
          id: "podtpl_ornament",
          handle: "ornament",
          version: 1,
          personaliser_config: ORNAMENT_CONFIG,
        },
        pod_design: {
          id: "poddes_wreath",
          uid: "wreath",
          overrides: null,
        },
      },
    },
    var_hoodie: {
      id: "var_hoodie",
      options: [{ value: "M", option: { title: "Size" } }],
      product: {
        id: "prod_hoodie",
        handle: "pine-ridge-classic-hoodie",
        pod_template: {
          id: "podtpl_hoodie",
          handle: "hoodie",
          version: 1,
          personaliser_config: PLAIN_HOODIE_CONFIG,
        },
        pod_design: {
          id: "poddes_ridge",
          uid: "pine-ridge-classic",
          overrides: null,
        },
      },
    },
    var_missing_template: {
      id: "var_missing_template",
      product: {
        id: "prod_broken",
        handle: "broken",
        pod_template: null,
        pod_design: { id: "poddes_1", uid: "x", overrides: null },
      },
    },
    var_photo_strict: {
      id: "var_photo_strict",
      product: {
        id: "prod_ps",
        handle: "photo-strict",
        pod_template: {
          id: "podtpl_ps",
          handle: "photo-mug",
          version: 1,
          personaliser_config: PHOTO_STRICT_CONFIG,
        },
        pod_design: { id: "poddes_ps", uid: "ps", overrides: null },
      },
    },
    var_photo_warn: {
      id: "var_photo_warn",
      product: {
        id: "prod_pw",
        handle: "photo-warn",
        pod_template: {
          id: "podtpl_pw",
          handle: "photo-mug-warn",
          version: 1,
          personaliser_config: PHOTO_WARN_CONFIG,
        },
        pod_design: { id: "poddes_pw", uid: "pw", overrides: null },
      },
    },
  }

  const validFp = computeConfigFingerprint(ORNAMENT_CONFIG)
  const photoStrictFp = computeConfigFingerprint(PHOTO_STRICT_CONFIG)
  const photoWarnFp = computeConfigFingerprint(PHOTO_WARN_CONFIG)

  it("allows plain product without personalization keys and rejects personalization keys on plain product (A05)", async () => {
    const { container } = makeContainer(variants)
    const ok = await validateAndSnapshotPersonalisation(container, "var_hoodie", undefined)
    expect(ok.isPersonalised).toBe(false)

    await expect(
      validateAndSnapshotPersonalisation(container, "var_hoodie", {
        _data: { name: "Sneaky" },
      })
    ).rejects.toThrow(/not allowed on non-personalized/i)
  })

  it("fails closed when variant, template, or design link is missing (A04)", async () => {
    const { container } = makeContainer(variants)
    await expect(
      validateAndSnapshotPersonalisation(container, "var_does_not_exist", undefined)
    ).rejects.toThrow(MedusaError)

    await expect(
      validateAndSnapshotPersonalisation(container, "var_missing_template", undefined)
    ).rejects.toThrow(/template or design link is missing/i)
  })

  it("stores canonical data + immutable snapshot and rejects non-canonical _data or extra metadata keys (A01, A06, A47)", async () => {
    const { container, snapshots } = makeContainer(variants)

    // Trimming whitespace is canonical and stored trimmed + snapshot minted
    const res = await validateAndSnapshotPersonalisation(container, "var_ornament", {
      _template: "ornament@1",
      _config: validFp,
      _data: { name: "  The Parkers  ", font: [0, "script"] },
    })
    expect(res.isPersonalised).toBe(true)
    expect(res.snapshotId).toBe("podsnap_1")
    expect(res.canonicalMetadata).toEqual({
      _template: "ornament@1",
      _config: validFp,
      _data: { name: "The Parkers", font: [0, "script"] },
      _snapshot: "podsnap_1",
    })
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0].template_handle).toBe("ornament")
    expect(snapshots[0].variant_id).toBe("var_ornament")

    // Editing creates a NEW immutable snapshot
    const edited = await validateAndSnapshotPersonalisation(
      container,
      "var_ornament",
      {
        _template: "ornament@1",
        _config: validFp,
        _data: { name: "The Robinsons", font: [1, "serif"] },
      },
      { forceNewSnapshot: true }
    )
    expect(edited.snapshotId).toBe("podsnap_2")
    expect(snapshots).toHaveLength(2)

    // Extra metadata key rejected
    await expect(
      validateAndSnapshotPersonalisation(container, "var_ornament", {
        _template: "ornament@1",
        _config: validFp,
        _data: { name: "The Parkers", font: [0, "script"] },
        evil_override: 0,
      })
    ).rejects.toThrow(/Unexpected metadata key/i)

    // Non-canonical _data (emoji stripped) rejected
    await expect(
      validateAndSnapshotPersonalisation(container, "var_ornament", {
        _template: "ornament@1",
        _config: validFp,
        _data: { name: "Parkers \uD83D\uDE00", font: [0, "script"] },
      })
    ).rejects.toThrow(/unsupported characters|canonical/i)

    // Metadata > 12 KB rejected
    await expect(
      validateAndSnapshotPersonalisation(container, "var_ornament", {
        _template: "ornament@1",
        _config: validFp,
        _data: { name: "A".repeat(13000), font: [0, "script"] },
      })
    ).rejects.toThrow(/12 KB/i)
  })

  it("enforces photo upload ownership and minPx blocking vs low_resolution warning (A02, A08, A33, A52)", async () => {
    const uploads = {
      podupl_small001: {
        id: "podupl_small001",
        owner_token: OWNER_A,
        width: 400,
        height: 400,
        attached_cart_id: null,
      },
      podupl_large001: {
        id: "podupl_large001",
        owner_token: OWNER_A,
        width: 1200,
        height: 1200,
        attached_cart_id: null,
      },
    }
    const { container, attached } = makeContainer(variants, uploads)

    // Wrong owner rejected
    await expect(
      validateAndSnapshotPersonalisation(
        container,
        "var_photo_strict",
        {
          _template: "photo-mug@1",
          _config: photoStrictFp,
          _data: { photo: { id: "podupl_large001", zoom: 1, x: 0, y: 0, cut: false } },
        },
        { ownerToken: OWNER_B, cartId: "cart_1" }
      )
    ).rejects.toThrow(/belongs to another session/i)

    // Below minPx blocked when allowLowResolution is false
    await expect(
      validateAndSnapshotPersonalisation(
        container,
        "var_photo_strict",
        {
          _template: "photo-mug@1",
          _config: photoStrictFp,
          _data: { photo: { id: "podupl_small001", zoom: 1, x: 0, y: 0, cut: false } },
        },
        { ownerToken: OWNER_A, cartId: "cart_1" }
      )
    ).rejects.toThrow(/too small/i)

    // Below minPx allowed with _low_resolution: true when allowLowResolution is true
    const warnRes = await validateAndSnapshotPersonalisation(
      container,
      "var_photo_warn",
      {
        _template: "photo-mug-warn@1",
        _config: photoWarnFp,
        _data: { photo: { id: "podupl_small001", zoom: 1, x: 0, y: 0, cut: false } },
      },
      { ownerToken: OWNER_A, cartId: "cart_1" }
    )
    expect(warnRes.lowResolution).toBe(true)
    expect(warnRes.canonicalMetadata?._low_resolution).toBe(true)
    expect(attached).toContainEqual(
      expect.objectContaining({
        id: "podupl_small001",
        status: "attached",
        attached_cart_id: "cart_1",
      })
    )
  })
})

import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import {
  addToCartWorkflow,
  completeCartWorkflow,
  createCartWorkflow,
  updateLineItemInCartWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  byteLengthUtf8,
  canonicalStringify,
  checkCanonicalPersonaliserData,
  computeConfigFingerprint,
  isConfigPersonalised,
  isPlainObject,
  MAX_DATA_ANSWERS,
  MAX_DATA_BYTES,
  MAX_LINE_METADATA_BYTES,
  validatePersonaliserData,
  type PersonaliserConfig,
  type PhotoDataValue,
  type PhotoField,
} from "@pod-store/personalizer"
import { buildVariantKey } from "../../lib/catalog-data"
import type { QueryGraphLike } from "../../lib/pagination"
import {
  type PersonaliserConfig as BackendPersonaliserConfig,
  type PersonaliserOverrides,
  resolvePersonaliserConfig,
} from "../../lib/personalizer-config"
import {
  attachPersonalisationUploadToCartAtomic,
  resolvePgConnectionOptional,
  UploadAttachmentError,
} from "../../lib/upload-attachments"
import { POD_MODULE } from "../../modules/pod"
import type PodModuleService from "../../modules/pod/service"
import { computeTemplateFontHashes } from "../../modules/fulfil/print-builder"

const PERSONALISATION_META_KEYS = new Set([
  "_template",
  "_data",
  "_config",
  "_snapshot",
  "_low_resolution",
])

const CLIENT_ALLOWED_META_KEYS = new Set(["_template", "_data", "_config"])

interface VariantPersonaliserGraphRow {
  id: string
  options?: Array<{ value: string; option?: { title: string } }>
  product?: {
    id: string
    handle: string
    pod_template?: {
      id: string
      handle: string
      version: number
      print_area?: Record<string, unknown> | null
      personaliser_config: BackendPersonaliserConfig
    } | null
    pod_design?: {
      id: string
      uid: string
      overrides: PersonaliserOverrides | null
      print_art?: Record<string, string> | null
      print_mode?: "art-and-text" | "text-only" | null
    } | null
  } | null
}

export interface ValidateLineContext {
  cartId?: string | null
  ownerToken?: string | null
  destinationCountry?: string
  /**
   * When true (checkout completion), every referenced photo MUST already be attached to `cartId`
   * with `status = 'attached'` and `purpose = 'personalisation'`.
   */
  requireAttachedToCart?: boolean
  /**
   * When true, always mint a new immutable snapshot row (used on line add and edit).
   * When false (e.g. quantity-only update reusing an already-verified snapshot), verifies the
   * existing `_snapshot` row instead of creating a duplicate.
   */
  forceNewSnapshot?: boolean
  /**
   * When true, allows verified server-managed `_snapshot` and `_low_resolution` keys already
   * stored on an existing line (e.g. when the workflow hook runs after the route minted a snapshot
   * or during quantity-only updates).
   */
  allowVerifiedServerKeys?: boolean
}

export interface ValidatedPersonalisationOutput {
  isPersonalised: boolean
  canonicalMetadata: Record<string, unknown> | undefined
  snapshotId: string | null
  lowResolution: boolean
}

function resolvePodServiceOptional(
  container: Pick<MedusaContainer, "resolve">
): PodModuleService | null {
  try {
    return container.resolve(POD_MODULE) as PodModuleService
  } catch {
    return null
  }
}

export async function validateAndSnapshotPersonalisation(
  container: Pick<MedusaContainer, "resolve">,
  variantId: string,
  metadata: Record<string, unknown> | null | undefined,
  context: ValidateLineContext = {}
): Promise<ValidatedPersonalisationOutput> {
  if (!variantId || typeof variantId !== "string") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A valid variant_id is required.")
  }

  if (metadata !== undefined && metadata !== null) {
    if (!isPlainObject(metadata)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Line metadata must be an object.")
    }
    if (byteLengthUtf8(metadata) > MAX_LINE_METADATA_BYTES) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Line metadata exceeds the 12 KB size limit."
      )
    }
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryGraphLike
  const { data } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "options.value",
      "options.option.title",
      "product.id",
      "product.handle",
      "product.pod_template.id",
      "product.pod_template.handle",
      "product.pod_template.version",
      "product.pod_template.print_area",
      "product.pod_template.personaliser_config",
      "product.pod_design.id",
      "product.pod_design.uid",
      "product.pod_design.overrides",
      "product.pod_design.print_art",
      "product.pod_design.print_mode",
    ],
    filters: { id: variantId },
  })

  const row = (data as VariantPersonaliserGraphRow[])[0]
  if (!row || !row.product) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Selected product variant was not found."
    )
  }

  const template = row.product.pod_template
  const design = row.product.pod_design

  // Item 2 (A04): fail closed if template or design link is missing
  if (!template || !design) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Product template or design link is missing; item cannot be added to cart."
    )
  }

  let resolved: PersonaliserConfig | null
  try {
    resolved = resolvePersonaliserConfig(
      template.personaliser_config,
      design.overrides,
      template.handle,
      template.version
    )
  } catch (err) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      err instanceof Error ? err.message : "Personalization configuration is invalid."
    )
  }

  // Item 2 (A05): non-personalised product must NOT carry any personalisation key
  if (!isConfigPersonalised(resolved) || !resolved) {
    if (metadata && isPlainObject(metadata)) {
      for (const k of Object.keys(metadata)) {
        if (PERSONALISATION_META_KEYS.has(k)) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            "Personalization metadata is not allowed on non-personalized products."
          )
        }
        if (k === "_qty_break" && !context.allowVerifiedServerKeys) {
          throw new MedusaError(
            MedusaError.Types.INVALID_DATA,
            'Unexpected metadata key "_qty_break" is not permitted on cart lines.'
          )
        }
      }
    }
    return {
      isPersonalised: false,
      canonicalMetadata: undefined,
      snapshotId: null,
      lowResolution: false,
    }
  }

  const meta = metadata && isPlainObject(metadata) ? metadata : null
  if (!meta) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Personalization details are required for this product."
    )
  }

  // Item 1 (A01): reject any unexpected keys beyond _template, _data, _config
  // (server-managed _snapshot / _low_resolution are only permitted when verified in DB)
  for (const key of Object.keys(meta)) {
    if (CLIENT_ALLOWED_META_KEYS.has(key)) continue
    if (
      context.allowVerifiedServerKeys &&
      (key === "_snapshot" || key === "_low_resolution" || key === "_qty_break")
    ) {
      continue
    }
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Unexpected metadata key "${key}" is not permitted on personalized lines.`
    )
  }

  const expectedTemplate = `${template.handle}@${template.version}`
  const expectedFingerprint = computeConfigFingerprint(resolved)

  if (typeof meta._template !== "string" || meta._template !== expectedTemplate) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Personalization template mismatch. Expected ${expectedTemplate}.`
    )
  }

  if (typeof meta._config !== "string" || meta._config !== expectedFingerprint) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Personalization configuration is out of date. Refresh the product page and try again."
    )
  }

  if (!isPlainObject(meta._data)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Personalization answers (_data) are missing."
    )
  }

  if (Object.keys(meta._data).length > MAX_DATA_ANSWERS) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Too many personalization answers (maximum ${MAX_DATA_ANSWERS}).`
    )
  }
  if (byteLengthUtf8(meta._data) > MAX_DATA_BYTES) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Personalization answers exceed the 8 KB size limit."
    )
  }

  const result = validatePersonaliserData(resolved, meta._data)
  if (!result.valid) {
    const firstMsg =
      Object.values(result.errors)[0] || "Personalization details failed validation."
    throw new MedusaError(MedusaError.Types.INVALID_DATA, firstMsg)
  }

  // Item 1 (A01): reject if client _data differs from canonical normalized form after trimming
  const canonicalCheck = checkCanonicalPersonaliserData(meta._data, result.normalizedData)
  if (!canonicalCheck.ok) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, canonicalCheck.reason)
  }

  const podService = resolvePodServiceOptional(container)

  // Items 9 & 11 (A02, A08, A33, A52) + T14 Items 1 & 2 (N01, Finding 07):
  // Verify uploaded photo existence, purpose="personalisation", lifecycle status, ownership, and minPx.
  let lowResolution = false
  const photoUploadIdsToAttach: string[] = []
  const pg = resolvePgConnectionOptional(container)

  for (const field of resolved.fields) {
    if (field.type !== "photo") continue
    const val = result.normalizedData[field.id]
    if (!val || val === "later" || typeof val !== "object" || Array.isArray(val)) continue
    const photoVal = val as PhotoDataValue
    const pf = field as PhotoField

    if (!podService && !pg) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Photo upload verification service is unavailable."
      )
    }

    let uploadRow:
      | {
          id: string
          width: number
          height: number
          owner_token: string
          owner_key?: string | null
          purpose?: string | null
          status?: string | null
          attached_cart_id?: string | null
          attached_order_id?: string | null
          attached_entity_type?: string | null
          attached_entity_id?: string | null
        }
      | undefined

    if (podService) {
      const uploads = await podService.listPodUploads({ id: photoVal.id }, { take: 1 })
      uploadRow = uploads[0] as typeof uploadRow
    }
    if (!uploadRow && pg) {
      const q = await pg.raw(
        `select id, width, height, owner_token, owner_key, purpose, status,
                attached_cart_id, attached_order_id, attached_entity_type, attached_entity_id
         from "pod_upload" where "id" = ? and "deleted_at" is null limit 1`,
        [photoVal.id]
      )
      uploadRow = q.rows?.[0] as typeof uploadRow
    }

    if (!uploadRow) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Uploaded photo for ${pf.label.toLowerCase()} was not found.`
      )
    }

    // Strict purpose check: review/support uploads may never be used for personalisation
    const purpose = uploadRow.purpose ?? "personalisation"
    if (purpose !== "personalisation") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Uploaded photo for ${pf.label.toLowerCase()} cannot be used for product personalization.`
      )
    }

    // Strict lifecycle status check: deleting uploads are always refused
    const uploadStatus = uploadRow.status ?? (uploadRow.attached_cart_id || uploadRow.attached_order_id || uploadRow.attached_entity_id ? "attached" : "ready")
    if (uploadStatus === "deleting") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Uploaded photo for ${pf.label.toLowerCase()} has expired and is being removed. Please upload it again.`
      )
    }

    // Never allow reusing an upload already bound to a placed order or non-cart entity
    if (uploadRow.attached_order_id) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Uploaded photo for ${pf.label.toLowerCase()} is already attached to a placed order.`
      )
    }
    if (
      uploadRow.attached_entity_id &&
      uploadRow.attached_entity_type &&
      uploadRow.attached_entity_type !== "cart"
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Uploaded photo for ${pf.label.toLowerCase()} is already attached to another record.`
      )
    }

    // Refuse photos attached to a different cart
    if (uploadRow.attached_cart_id && uploadRow.attached_cart_id !== context.cartId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Uploaded photo for ${pf.label.toLowerCase()} belongs to another cart.`
      )
    }

    const ownsByToken = Boolean(
      context.ownerToken &&
        (uploadRow.owner_token === context.ownerToken || uploadRow.owner_key === context.ownerToken)
    )
    const ownsByCart = Boolean(context.cartId && uploadRow.attached_cart_id === context.cartId)

    if (context.requireAttachedToCart) {
      if (!ownsByCart || uploadStatus !== "attached") {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Uploaded photo for ${pf.label.toLowerCase()} is not attached to this cart.`
        )
      }
      if (context.ownerToken && !ownsByToken) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Uploaded photo for ${pf.label.toLowerCase()} belongs to another session.`
        )
      }
    } else {
      if (!ownsByToken && !ownsByCart) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Uploaded photo for ${pf.label.toLowerCase()} belongs to another session.`
        )
      }
      // If already attached to this cart, refuse if a different session token is trying to use it
      if (ownsByCart && context.ownerToken && !ownsByToken) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Uploaded photo for ${pf.label.toLowerCase()} belongs to another session.`
        )
      }
      // If unattached, it must be in 'ready' state
      if (!ownsByCart && uploadStatus !== "ready") {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Uploaded photo for ${pf.label.toLowerCase()} is not ready to attach.`
        )
      }
    }

    if (pf.minPx && Math.min(uploadRow.width, uploadRow.height) < pf.minPx) {
      if (pf.allowLowResolution) {
        lowResolution = true
      } else {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Photo for ${pf.label.toLowerCase()} is too small (${uploadRow.width}x${uploadRow.height}px; minimum ${pf.minPx}px required).`
        )
      }
    }

    photoUploadIdsToAttach.push(uploadRow.id)
  }

  // Item 7 (A47): verify existing snapshot or create a new immutable personalisation_snapshot row
  let snapshotId: string | null = null
  const existingSnapshotId =
    context.allowVerifiedServerKeys && typeof meta._snapshot === "string" ? meta._snapshot : null

  if (podService) {
    if (existingSnapshotId && !context.forceNewSnapshot) {
      const snaps = await podService.listPersonalisationSnapshots(
        { id: existingSnapshotId },
        { take: 1 }
      )
      const snap = snaps[0]
      if (
        !snap ||
        snap.variant_id !== variantId ||
        snap.config_fingerprint !== expectedFingerprint ||
        snap.template_handle !== template.handle ||
        snap.template_version !== template.version ||
        canonicalStringify(snap.canonical_answers) !== canonicalStringify(result.normalizedData)
      ) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Personalization snapshot is invalid or out of date."
        )
      }
      snapshotId = snap.id
      lowResolution = Boolean(snap.low_resolution)
    } else {
      const optionMap: Record<string, string> = {}
      for (const ov of row.options || []) {
        if (ov.option?.title) optionMap[ov.option.title] = ov.value
      }
      const variantKey = buildVariantKey(optionMap)
      const selectedSupplySource = await podService.selectSupplySource({
        templateHandle: template.handle,
        variantKey,
        destinationCountry: context.destinationCountry || "US",
      })

      const plainAnswers: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(result.normalizedData)) {
        plainAnswers[k] = v
      }

      const snapshotConfig = structuredClone(resolved) as unknown as Record<string, unknown>
      if (template.print_area && typeof template.print_area === "object") {
        snapshotConfig.print_area = structuredClone(template.print_area)
      }
      const fontHashes = computeTemplateFontHashes(resolved)
      snapshotConfig.font_hashes = fontHashes
      snapshotConfig.print_mode = design.print_mode || "art-and-text"
      snapshotConfig.print_art = design.print_art ?? null
      snapshotConfig.design_uid = design.uid

      const createdSnap = await podService.createPersonalisationSnapshots({
        template_handle: template.handle,
        template_version: template.version,
        config_fingerprint: expectedFingerprint,
        variant_id: variantId,
        resolved_config: snapshotConfig,
        canonical_answers: plainAnswers,
        selected_supply_source: selectedSupplySource
          ? (selectedSupplySource as unknown as Record<string, unknown>)
          : null,
        font_hashes: fontHashes,
        low_resolution: lowResolution,
      })
      snapshotId = createdSnap.id
    }

    if (context.cartId && photoUploadIdsToAttach.length > 0 && !context.requireAttachedToCart) {
      for (const uid of photoUploadIdsToAttach) {
        if (pg) {
          try {
            await attachPersonalisationUploadToCartAtomic(pg, {
              uploadId: uid,
              cartId: context.cartId,
              ownerToken: context.ownerToken,
              allowSameCartReuse: true,
            })
          } catch (err) {
            if (err instanceof UploadAttachmentError) {
              throw new MedusaError(MedusaError.Types.INVALID_DATA, err.message)
            }
            throw err
          }
        } else if (podService) {
          await podService.updatePodUploads({
            id: uid,
            status: "attached",
            attached_cart_id: context.cartId,
            attached_entity_type: "cart",
            attached_entity_id: context.cartId,
          })
        }
      }
    }
  }

  const canonicalMetadata: Record<string, unknown> = {
    _template: expectedTemplate,
    _config: expectedFingerprint,
    _data: { ...result.normalizedData },
    ...(snapshotId ? { _snapshot: snapshotId } : {}),
    ...(lowResolution ? { _low_resolution: true } : {}),
  }

  if (byteLengthUtf8(canonicalMetadata) > MAX_LINE_METADATA_BYTES) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Canonical line metadata exceeds the 12 KB size limit."
    )
  }

  return {
    isPersonalised: true,
    canonicalMetadata,
    snapshotId,
    lowResolution,
  }
}

export async function validateCartLinePersonalisation(
  container: Pick<MedusaContainer, "resolve">,
  variantId: string,
  metadata: Record<string, unknown> | null | undefined,
  context: ValidateLineContext = {}
): Promise<ValidatedPersonalisationOutput> {
  return validateAndSnapshotPersonalisation(container, variantId, metadata, context)
}

addToCartWorkflow.hooks.validate(async ({ input, cart }, { container }) => {
  const items = Array.isArray(input.items) ? input.items : []
  for (const item of items) {
    if (!item?.variant_id) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Each cart item requires a variant_id.")
    }
    const validated = await validateAndSnapshotPersonalisation(
      container,
      item.variant_id,
      item.metadata as Record<string, unknown> | null | undefined,
      {
        cartId: (cart as { id?: string } | undefined)?.id ?? input.cart_id ?? null,
        allowVerifiedServerKeys: true,
      }
    )
    item.metadata = validated.canonicalMetadata
  }
})

createCartWorkflow.hooks.validate(async ({ input }, { container }) => {
  const items = Array.isArray(input.items) ? input.items : []
  for (const item of items) {
    if (!item?.variant_id) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Each cart item requires a variant_id.")
    }
    const validated = await validateAndSnapshotPersonalisation(
      container,
      item.variant_id,
      item.metadata as Record<string, unknown> | null | undefined,
      { allowVerifiedServerKeys: true }
    )
    item.metadata = validated.canonicalMetadata
  }
})

updateLineItemInCartWorkflow.hooks.validate(async ({ input, cart }, { container }) => {
  if (input.update?.quantity === 0) {
    return
  }
  const cartItems = Array.isArray((cart as { items?: unknown[] })?.items)
    ? (cart as {
        items: Array<{ id: string; variant_id?: string; metadata?: Record<string, unknown> }>
      }).items
    : []
  const existing = cartItems.find((li) => li.id === input.item_id)
  // Item 2 (A07): fail closed when line item or variant is missing
  if (!existing || !existing.variant_id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart line item was not found.")
  }

  const isMetadataEdit = input.update?.metadata !== undefined
  const effectiveMeta = isMetadataEdit
    ? (input.update.metadata as Record<string, unknown> | null)
    : existing.metadata

  const validated = await validateAndSnapshotPersonalisation(
    container,
    existing.variant_id,
    effectiveMeta,
    {
      cartId: (cart as { id?: string } | undefined)?.id ?? input.cart_id ?? null,
      allowVerifiedServerKeys: true,
      forceNewSnapshot: isMetadataEdit && !effectiveMeta?._snapshot,
    }
  )

  if (isMetadataEdit && input.update) {
    input.update.metadata = validated.canonicalMetadata
  }
})

export interface CartForCompletionCheck {
  id: string
  shipping_address?: { country_code?: string | null } | null
  items?: Array<{
    id?: string
    variant_id?: string | null
    quantity?: number
    metadata?: Record<string, unknown> | null
  }>
}

/**
 * Re-validates every line item on a cart at completion time using the exact same
 * `validateAndSnapshotPersonalisation` rules as at add time. Refuses completion on
 * any invalid or missing personalisation and verifies `_snapshot` integrity.
 */
export function extractPhotoUploadIdsFromMetadata(
  metadata: Record<string, unknown> | null | undefined
): string[] {
  if (!metadata || !isPlainObject(metadata) || !isPlainObject(metadata._data)) {
    return []
  }
  const ids = new Set<string>()
  for (const val of Object.values(metadata._data)) {
    if (isPlainObject(val) && typeof val.id === "string" && val.id.trim()) {
      ids.add(val.id.trim())
    }
  }
  return [...ids]
}

export async function validateCartLinesForCompletion(
  container: Pick<MedusaContainer, "resolve">,
  cart: CartForCompletionCheck,
  options?: { ownerToken?: string | null }
): Promise<void> {
  const items = Array.isArray(cart.items) ? cart.items : []
  if (items.length === 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Cannot complete an empty cart.")
  }

  const destinationCountry =
    cart.shipping_address?.country_code?.trim().toUpperCase() || "US"

  for (const item of items) {
    if (!item?.variant_id) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "A cart line item is missing its product variant."
      )
    }

    const validated = await validateAndSnapshotPersonalisation(
      container,
      item.variant_id,
      item.metadata ?? null,
      {
        cartId: cart.id,
        ownerToken: options?.ownerToken ?? null,
        destinationCountry,
        requireAttachedToCart: true,
        allowVerifiedServerKeys: true,
        forceNewSnapshot: false,
      }
    )

    if (validated.isPersonalised) {
      const existingSnap =
        item.metadata && typeof item.metadata._snapshot === "string"
          ? item.metadata._snapshot
          : null
      if (!existingSnap || !validated.snapshotId || existingSnap !== validated.snapshotId) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Personalization snapshot is missing or out of date. Re-save your customization and try again."
        )
      }
    }
  }
}

completeCartWorkflow.hooks.validate(async ({ cart }, { container }) => {
  await validateCartLinesForCompletion(
    container,
    cart as unknown as CartForCompletionCheck
  )
})

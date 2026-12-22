import { describe, expect, it } from "vitest"
import { buildOrderTrackingPayload } from "../../../lib/order-confirmation-builder"
import { FULFIL_MODULE } from "../index"
import { MerchizeApiError, MerchizeFulfilAdapter, MerchizeUnverifiedLiveError } from "../adapters/merchize"
import {
  mapMerchizeStatusResponse,
  mapRequestToMerchizePayload,
  MERCHIZE_UNVERIFIED_COUNT,
  resolveMerchizePrintPosition,
} from "../adapters/merchize-map"
import type { FulfilSubmitRequest } from "../adapters/types"

function makeSampleRequest(templateHandle: string): FulfilSubmitRequest {
  return {
    request_id: "flreq_4a_01",
    idempotency_key: "order_4a_1:merchize:VN",
    order_id: "order_4a_1",
    order_number: "1099",
    supplier_code: "merchize",
    ship_from_country: "VN",
    customer_email: "buyer@example.com",
    shipping_address: {
      first_name: "Alex",
      last_name: "Rivera",
      address_1: "100 Congress Ave",
      city: "Austin",
      province: "TX",
      postal_code: "78701",
      country_code: "US",
    },
    lines: [
      {
        line_item_id: "ordli_1",
        title: "Sample POD Item",
        variant_title: "Default",
        template_handle: templateHandle,
        variant_key: "Size=Default",
        supplier_sku: "MZ-SAMPLE-1",
        quantity: 1,
        unit_price_minor: 2495,
        unit_cost_minor: 750,
        currency: "USD",
        print_file_url: "https://cdn.example.test/print.png",
        print_file_local_path: null,
        print_width_px: 2550,
        print_height_px: 1050,
        photo_signed_urls: {},
        personalisation_answers: [],
      },
    ],
    created_at: "2026-12-22T02:00:00.000Z",
  }
}

describe("Merchize Step 4a hardening (2.1)", () => {
  it("maps Merchize print positions by template category", () => {
    expect(resolveMerchizePrintPosition("mug")).toBe("wrap")
    expect(resolveMerchizePrintPosition("tumbler")).toBe("wrap")
    expect(resolveMerchizePrintPosition("hoodie")).toBe("front")
    expect(resolveMerchizePrintPosition("blanket")).toBe("all_over")
    expect(resolveMerchizePrintPosition("canvas")).toBe("all_over")
    expect(resolveMerchizePrintPosition("ornament")).toBe("front")

    const mugPayload = mapRequestToMerchizePayload(makeSampleRequest("mug"))
    expect(mugPayload.items[0].print_files[0].position).toBe("wrap")

    const blanketPayload = mapRequestToMerchizePayload(makeSampleRequest("blanket"))
    expect(blanketPayload.items[0].print_files[0].position).toBe("all_over")
  })

  it("extracts multi-parcel shipments and deduplicates tracking numbers", () => {
    const multi = mapMerchizeStatusResponse("MZ-1099", {
      data: {
        fulfillment_status: "shipped",
        shipments: [
          {
            carrier: "USPS",
            tracking_number: "9400111111111111111111",
            tracking_url: "https://track.example/1",
            status: "shipped",
          },
          {
            carrier: "UPS",
            tracking_number: "1Z999AA10123456784",
            tracking_url: "https://track.example/2",
            status: "delivered",
          },
          {
            carrier: "UPS",
            tracking_number: "1Z999AA10123456784",
            tracking_url: "https://track.example/2",
            status: "delivered",
          },
        ],
      },
    })

    expect(multi.status).toBe("shipped")
    expect(multi.tracking_number).toBe("9400111111111111111111")
    expect(multi.shipments).toHaveLength(2)
    expect(multi.shipments?.[1]).toMatchObject({
      carrier: "UPS",
      tracking_number: "1Z999AA10123456784",
      status: "delivered",
    })

    const fulfillmentsFormat = mapMerchizeStatusResponse("MZ-1100", {
      data: {
        fulfillments: [
          { company: "DHL", number: "DHL-001", status: "delivered" },
        ],
      },
    })
    expect(fulfillmentsFormat.status).toBe("delivered")
    expect(fulfillmentsFormat.tracking_carrier).toBe("DHL")
    expect(fulfillmentsFormat.shipments).toHaveLength(1)
  })

  it("classifies 4xx vs 429/5xx HTTP errors via MerchizeApiError and keeps UNVERIFIED guard", async () => {
    expect(MERCHIZE_UNVERIFIED_COUNT).toBe(14)
    expect(
      () =>
        new MerchizeFulfilAdapter({
          baseUrl: "https://api.supplier.test/bo-api",
          apiKey: "test-key",
        })
    ).toThrow(MerchizeUnverifiedLiveError)

    const adapter = new MerchizeFulfilAdapter({
      baseUrl: "https://api.supplier.test/bo-api",
      apiKey: "test-key",
      allowUnverified: true,
      fetchImpl: async (url) => {
        if (String(url).includes("rate-limit")) {
          return new Response(JSON.stringify({ message: "Too many requests" }), { status: 429 })
        }
        return new Response(JSON.stringify({ message: "Invalid SKU" }), { status: 422 })
      },
    })

    try {
      await adapter.status("rate-limit")
      expect.unreachable("Expected MerchizeApiError for 429")
    } catch (err) {
      expect(err).toBeInstanceOf(MerchizeApiError)
      expect((err as MerchizeApiError).statusCode).toBe(429)
      expect((err as MerchizeApiError).retryable).toBe(true)
    }

    try {
      await adapter.status("bad-sku")
      expect.unreachable("Expected MerchizeApiError for 422")
    } catch (err) {
      expect(err).toBeInstanceOf(MerchizeApiError)
      expect((err as MerchizeApiError).statusCode).toBe(422)
      expect((err as MerchizeApiError).retryable).toBe(false)
    }
  })

  it("expands shipments_json into multiple parcels in buildOrderTrackingPayload", async () => {
    const container = {
      resolve(key: string) {
        if (key === FULFIL_MODULE) {
          return {
            async listFulfilOrderStates() {
              return [{ status: "shipped", cancelled_at: null }]
            },
            async listAllRequests() {
              return [
                {
                  id: "flreq_multi_1",
                  status: "shipped",
                  ship_from_country: "VN",
                  tracking_carrier: "USPS",
                  tracking_number: "9400111",
                  tracking_url: "https://track.example/1",
                  shipped_at: "2026-12-22T01:00:00Z",
                  delivered_at: null,
                  submitted_at: "2026-12-21T10:00:00Z",
                  shipments_json: [
                    {
                      carrier: "USPS",
                      tracking_number: "9400111",
                      tracking_url: "https://track.example/1",
                      status: "shipped",
                    },
                    {
                      carrier: "UPS",
                      tracking_number: "1Z999222",
                      tracking_url: "https://track.example/2",
                      status: "delivered",
                    },
                  ],
                },
              ]
            },
          }
        }
        throw new Error(`Unexpected resolve: ${key}`)
      },
    }

    const payload = await buildOrderTrackingPayload(
      container,
      {
        id: "ord_multi_1",
        display_id: 77,
        email: "buyer@example.com",
        created_at: "2026-12-21T09:00:00Z",
        total: 49.95,
        currency_code: "usd",
        items: [{ id: "li_1", title: "Blanket + Mug", quantity: 2, unit_price: 25 }],
        fulfillments: [],
      },
      { verifiedAccess: false }
    )

    expect(payload.shipments).toHaveLength(2)
    expect(payload.shipments[0]).toMatchObject({
      parcel_index: 1,
      total_parcels: 2,
      tracking_number: "9400111",
      carrier: "USPS",
    })
    expect(payload.shipments[1]).toMatchObject({
      parcel_index: 2,
      total_parcels: 2,
      tracking_number: "1Z999222",
      carrier: "UPS",
      status: "delivered",
    })
  })
})

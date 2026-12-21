# Supplier Source Data

This folder holds print supplier definitions and per-variant supply source tables.
Templates in `data/templates/` never store supplier costs, SKUs, or lead times; all supplier data lives here.

## Files

- `suppliers.json`: list of print suppliers (`code`, `name`, `adapter_key`, `active`, `ship_from_countries`).
  - `code` must match `^[a-z0-9-]+$`.
  - `adapter_key` must be one of `dry-run`, `manual`, `merchize`.
- `sources/<supplier>.csv`: one CSV per supplier, named by supplier `code`.

## CSV Columns

Every file in `sources/<supplier>.csv` must include this exact header row with no extra or missing columns:

```csv
template,option_values,supplier_sku,cost,currency,production_min,production_max,ship_from,destinations,priority,active,placeholder
```

| Column | Required | Format | Meaning |
| --- | --- | --- | --- |
| `template` | Yes | Template handle (e.g. `tshirt`, `mug`) | Must match a file in `data/templates/<handle>.json`. |
| `option_values` | Yes | Semicolon-separated `Axis=Value` pairs (e.g. `Size=M;Color=Black` or `Size=11 oz`) | Must match an exact variant combination defined by the template's `option_axes`. |
| `supplier_sku` | Yes | Non-empty string (e.g. `MZ-MUG-11OZ`) | Supplier's own product/blank SKU sent during fulfilment. |
| `cost` | Yes | Positive decimal with at most 2 decimal places (e.g. `7.50`, no exponent or hex) | Base production cost in major currency units; stored in minor units (`cost_minor`). |
| `currency` | Yes | Allow-listed ISO code (`USD`, `GBP`, `CAD`, `AUD`, `EUR`, `VND`) | Currency of `cost`. |
| `production_min` | Yes | Integer between `0` and `60` | Minimum production business days before dispatch. |
| `production_max` | Yes | Integer between `production_min` and `60` | Maximum production business days before dispatch. |
| `ship_from` | Yes | 2-letter ISO country code (e.g. `US`, `VN`) | Must be listed in the supplier's `ship_from_countries`. |
| `destinations` | Yes | Pipe-separated 2-letter country codes with no empty or duplicate entries (e.g. `US|CA|GB|AU`) | Countries listed in `data/site.json` that this source can ship to. |
| `priority` | Yes | Integer between `1` and `99` (`1` = highest priority) | Lower number wins when multiple active sources exist for the same variant. |
| `active` | Yes | `true` or `false` | Whether this individual supply source row is enabled for fulfillment and storefront availability. |
| `placeholder` | Yes | `true` or `false` | `true` for seeded sample rows; set to `false` once verified against a real supplier rate card. |

## Identity and Selection Rules

1. Supply source identity is `(supplier, template, variant, ship_from)`. One supplier may have multiple rows for the same variant if they ship from different `ship_from` countries.
2. Only rows with `active=true` belonging to a supplier with `active: true` and supporting the destination country are eligible.
3. Eligible sources are ordered by `priority` ascending, then `cost_minor` ascending, then `supplier_code` ascending.
4. Run `pnpm catalog:validate` (or `pnpm catalog:validate --strict` before production) after editing any CSV. Validation errors report the exact file name, row number, and column name.

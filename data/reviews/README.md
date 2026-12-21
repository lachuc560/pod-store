# Genuine Customer Review Import

**Only real customer reviews may be imported.** Do not invent, rewrite, or seed sample or synthetic reviews in `data/reviews/import/`. Every imported review must originate from a verified buyer on an existing storefront owned by this shop, backed by a real `source` and either an `order_ref` or a public `source_url`.

## Folder layout

- Place exported CSV files in `data/reviews/import/*.csv`.
- `data/reviews/import/example.csv` is header-only and contains no rows.

## Required columns

| Column | Required | Description |
| --- | --- | --- |
| `design_uid` | Yes | Design UID matching `data/designs/*.json` (for example `garden`). |
| `template` | Yes | Template handle matching `data/templates/*.json` (for example `mug`). Combined with `design_uid`, this resolves the product handle `<design_uid>-<template>`. |
| `rating` | Yes | Whole number from `1` to `5`. |
| `title` | Yes | Short review headline (2 to 120 characters). |
| `body` | Yes | Full customer review text (5 to 2000 characters). |
| `author_name` | Yes | Reviewer name as submitted by the customer (1 to 80 characters). Displayed on the home page as first name and last initial. |
| `date` | Yes | Original review date in ISO format (`YYYY-MM-DD` or full ISO-8601 timestamp). Cannot be in the future. |
| `source` | Yes | Originating storefront name (for example `Etsy` or `Shopify`). Shown on product pages as `Verified on <source>`. |
| `source_url` | Conditional | Public URL (`http://` or `https://`) to the original review. Required unless `order_ref` is provided. |
| `order_ref` | Conditional | External order reference ID from the originating storefront. Required unless `source_url` is provided. |
| `photo` | No | Optional customer photo URL (`http://` or `https://`) or local upload path (`/img/...` or `/api/uploads/...`). Leave blank if none. |

## Usage

Dry run (validates all CSV files under `data/reviews/import/`, writes nothing):

```bash
node tools/reviews/import.mjs
```

Live import (writes reviews as `pending` for moderation):

```bash
node tools/reviews/import.mjs --live
```

Live import with immediate approval (updates product search ratings immediately):

```bash
node tools/reviews/import.mjs --live --approve
```

## Idempotency

Imports are idempotent by `(source, order_ref)` when `order_ref` is set, or `(source, source_url)` otherwise. Running the importer twice with the same CSV files skips already-imported rows without creating duplicates.

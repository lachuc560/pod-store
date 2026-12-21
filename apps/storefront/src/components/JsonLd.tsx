import { serializeJsonLd } from "@/lib/jsonld"

export interface JsonLdProps {
  data: Record<string, unknown> | Array<Record<string, unknown>>
}

export function JsonLd({ data }: JsonLdProps) {
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger -- JSON-LD structured data serialized with HTML-safe character escaping
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  )
}

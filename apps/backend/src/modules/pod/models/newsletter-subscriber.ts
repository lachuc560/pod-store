import { model } from "@medusajs/framework/utils"

export const NewsletterSubscriber = model.define("newsletter_subscriber", {
  id: model.id({ prefix: "podsub" }).primaryKey(),
  email: model.text().unique(),
  consented_at: model.dateTime(),
  /** Where the address was first collected. */
  source: model.text().default("storefront-footer"),
  /** Where the consent currently in force was given; changes when the person resubscribes. */
  consent_source: model.text().nullable(),
  unsubscribed_at: model.dateTime().nullable(),
  unsubscribe_source: model.text().nullable(),
  /** none | pending | sending | sent | unknown | expired. The welcome email goes out once ever. */
  welcome_status: model.text().default("none"),
  welcome_claimed_at: model.dateTime().nullable(),
  welcome_sent_at: model.dateTime().nullable(),
})

export default NewsletterSubscriber

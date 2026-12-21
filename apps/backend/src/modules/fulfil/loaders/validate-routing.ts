import { loadRoutingConfig } from "../../pod/supply-selection"

/**
 * Item 16 (R45): Fails backend startup immediately if `data/suppliers/routing.json`
 * is missing or invalid. Never falls back to built-in rules.
 */
export default async function validateRoutingLoader(): Promise<void> {
  loadRoutingConfig()
}

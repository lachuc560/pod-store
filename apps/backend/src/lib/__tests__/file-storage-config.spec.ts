import { describe, expect, it } from "vitest"
import {
  buildFileProvidersConfig,
  describeFileStorageMode,
  resolveStorageProviderKind,
} from "../file-storage-config"

describe("File storage configuration (T08 item 4)", () => {
  it("defaults to local disk in development when no S3 env is set", () => {
    const env = { NODE_ENV: "development" }
    expect(resolveStorageProviderKind(env)).toBe("local")
    expect(describeFileStorageMode(env)).toEqual({ provider: "local" })

    const providers = buildFileProvidersConfig(env)
    expect(providers).toHaveLength(1)
    expect(providers[0].resolve).toBe("@medusajs/medusa/file-local")
    expect(providers[0].id).toBe("local")
    expect(providers[0].options.upload_dir).toBe("uploads")
    expect(providers[0].options.private_upload_dir).toBe("uploads/private")
  })

  it("configures S3-compatible provider from env vars with custom endpoint and path style", () => {
    const env = {
      STORAGE_PROVIDER: "s3",
      S3_BUCKET: "podstore-assets",
      S3_REGION: "us-east-1",
      S3_ENDPOINT: "https://s3.r2.example.com",
      S3_FILE_URL: "https://cdn.example.com",
      S3_ACCESS_KEY_ID: "AKIAEXAMPLE123",
      S3_SECRET_ACCESS_KEY: "secret_example_456",
      S3_FORCE_PATH_STYLE: "true",
      S3_DISABLE_ACL: "true",
    }

    expect(resolveStorageProviderKind(env)).toBe("s3")
    expect(describeFileStorageMode(env)).toEqual({
      provider: "s3",
      bucket: "podstore-assets",
      endpoint: "https://s3.r2.example.com",
    })

    const providers = buildFileProvidersConfig(env)
    expect(providers).toHaveLength(1)
    expect(providers[0].resolve).toBe("@medusajs/medusa/file-s3")
    expect(providers[0].id).toBe("s3")
    expect(providers[0].options).toMatchObject({
      bucket: "podstore-assets",
      region: "us-east-1",
      endpoint: "https://s3.r2.example.com",
      file_url: "https://cdn.example.com",
      access_key_id: "AKIAEXAMPLE123",
      secret_access_key: "secret_example_456",
      acl: false,
      additional_client_config: { forcePathStyle: true },
    })
  })

  it("fails fast when STORAGE_PROVIDER=s3 is missing required credentials", () => {
    expect(() =>
      buildFileProvidersConfig({
        STORAGE_PROVIDER: "s3",
        S3_BUCKET: "podstore-assets",
      })
    ).toThrow(/S3_REGION.*S3_ACCESS_KEY_ID.*S3_SECRET_ACCESS_KEY/)
  })

  it("rejects unknown STORAGE_PROVIDER values", () => {
    expect(() => resolveStorageProviderKind({ STORAGE_PROVIDER: "ftp" })).toThrow(
      /Unsupported STORAGE_PROVIDER/
    )
  })
})

import { describe as describePrefix, expect as expectPrefix, it as itPrefix } from "vitest"
import * as storageConfig from "../file-storage-config"

describePrefix("S3_PREFIX validation", () => {
  itPrefix("refuses a prefix containing a slash at start-up", () => {
    const build = storageConfig.buildFileProvidersConfig as (env: Record<string, string>) => unknown
    const env = {
      STORAGE_PROVIDER: "s3",
      S3_BUCKET: "b",
      S3_REGION: "us-east-1",
      S3_ACCESS_KEY_ID: "x",
      S3_SECRET_ACCESS_KEY: "y",
      S3_PREFIX: "prints/",
    }
    expectPrefix(() => build(env)).toThrow(/S3_PREFIX must not contain/)
  })
})

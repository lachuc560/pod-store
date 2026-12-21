import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { HelpfulVoteButton } from "../HelpfulVoteButton"
import {
  HELPFUL_VOTES_STORAGE_KEY,
  parseVotedIds,
  readVotedReviewIds,
  rememberVotedReview,
  responseMeansVoted,
} from "../helpful-votes"

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    raw: map,
  }
}

describe("remembered helpful votes", () => {
  it("writes the id on success and reads it back as a set", () => {
    const store = memoryStorage()
    rememberVotedReview("rev_01ABC", store)
    rememberVotedReview("rev_01ABC", store)
    rememberVotedReview("rev_02DEF", store)
    expect([...readVotedReviewIds(store)]).toEqual(["rev_01ABC", "rev_02DEF"])
  })

  it("ignores junk in storage and unsafe ids", () => {
    expect(parseVotedIds("not json")).toEqual([])
    expect(parseVotedIds('{"a":1}')).toEqual([])
    expect(parseVotedIds('["rev_ok1", 5, "<script>", "ab"]')).toEqual(["rev_ok1"])
    const store = memoryStorage()
    rememberVotedReview("../../x", store)
    expect(store.raw.has(HELPFUL_VOTES_STORAGE_KEY)).toBe(false)
  })

  it("caps the list so storage cannot grow without bound", () => {
    const ids = Array.from({ length: 500 }, (_, i) => `rev_${String(i).padStart(4, "0")}`)
    const store = memoryStorage({ [HELPFUL_VOTES_STORAGE_KEY]: JSON.stringify(ids) })
    rememberVotedReview("rev_new1", store)
    const stored = readVotedReviewIds(store)
    expect(stored.size).toBe(500)
    expect(stored.has("rev_new1")).toBe(true)
    expect(stored.has("rev_0000")).toBe(false)
  })

  it("a new vote or already_voted counts as voted; a failure does not", () => {
    expect(responseMeansVoted(true, { ok: true, added: true, already_voted: false })).toBe(true)
    expect(responseMeansVoted(true, { added: false, already_voted: true })).toBe(true)
    expect(responseMeansVoted(false, { error: "Review not found." })).toBe(false)
    expect(responseMeansVoted(true, null)).toBe(false)
  })

  it("server render of the static button starts unpressed (pressed state comes after hydration)", () => {
    const html = renderToStaticMarkup(
      <HelpfulVoteButton
        reviewId="rev_01ABC"
        helpfulCount={1}
        className="helpful"
        votedClassName="helpful-voted"
      />
    )
    expect(html).toContain('class="helpful"')
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('data-review-helpful="rev_01ABC"')
    expect(html).toContain("Helpful (1)")
  })
})

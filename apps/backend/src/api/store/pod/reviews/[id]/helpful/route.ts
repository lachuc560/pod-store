import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { clientIp } from "../../../../../../lib/client-ip"
import { isSecureRequest } from "../../../../../../lib/upload-security"
import { REVIEWS_MODULE } from "../../../../../../modules/reviews"
import {
  hashCustomerVoterId,
  hashVoterSessionToken,
  issueSignedVoterCookie,
  recordUniqueHelpfulVote,
  verifySignedVoterCookie,
  VOTER_COOKIE_NAME,
} from "../../../../../../modules/reviews/eligibility"
import { claimAnonymousHelpfulVoteByIp } from "../../../../../../modules/reviews/helpful-dedup"
import type ReviewsModuleService from "../../../../../../modules/reviews/service"

const SAFE_REVIEW_ID = /^[a-zA-Z0-9_-]{4,80}$/

function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=")
    if (idx === -1) continue
    const k = part.slice(0, idx).trim()
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      } catch {
        return part.slice(idx + 1).trim()
      }
    }
  }
  return null
}

function buildVoterSetCookieHeader(signedValue: string, secure: boolean): string {
  const parts = [
    `${VOTER_COOKIE_NAME}=${encodeURIComponent(signedValue)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${60 * 60 * 24 * 365}`,
  ]
  if (secure) parts.push("Secure")
  return parts.join("; ")
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const reviewId = String(req.params?.id || "").trim()
  if (!SAFE_REVIEW_ID.test(reviewId)) {
    res.status(400).json({ error: "Invalid review id." })
    return
  }

  const reviewsService = req.scope.resolve<ReviewsModuleService>(REVIEWS_MODULE)
  const existing = await reviewsService.listReviews({ id: reviewId, status: "approved" }, { take: 1 })
  if (!existing[0]) {
    res.status(404).json({ error: "Review not found." })
    return
  }

  // Signed-in customer votes by customer_id; anonymous shoppers use an HMAC-signed server cookie.
  const authCtx = req.auth_context
  const signedInCustomerId =
    authCtx?.actor_type === "customer" && typeof authCtx.actor_id === "string" && authCtx.actor_id.trim()
      ? authCtx.actor_id.trim()
      : null

  let voterHash: string
  let issuedCookieValue: string | null = null

  if (signedInCustomerId) {
    voterHash = hashCustomerVoterId(signedInCustomerId)
  } else {
    // One anonymous vote per review per address per 24 hours in Redis, whatever the cookie says.
    const requesterIp = clientIp(req)
    const allowedByIp = await claimAnonymousHelpfulVoteByIp(reviewId, requesterIp)
    if (!allowedByIp) {
      const counts = await reviewsService.countHelpfulVotesByReviewIds([reviewId])
      res.setHeader("Cache-Control", "no-store")
      res.status(200).json({
        ok: true,
        review_id: reviewId,
        added: false,
        already_voted: true,
        helpful_count: counts.get(reviewId) ?? 0,
      })
      return
    }

    const rawCookie = readCookieValue(req.headers.cookie, VOTER_COOKIE_NAME)
    const verifiedVoterId = verifySignedVoterCookie(rawCookie)
    if (verifiedVoterId) {
      voterHash = hashVoterSessionToken(verifiedVoterId)
    } else {
      // Missing or unsigned/tampered cookie: issue a new server-signed HMAC cookie and count once
      const issued = issueSignedVoterCookie()
      voterHash = hashVoterSessionToken(issued.voterId)
      issuedCookieValue = issued.cookieValue
    }
  }

  const outcome = await recordUniqueHelpfulVote(
    {
      async hasVote(rId, vHash) {
        const rows = await reviewsService.listReviewHelpfulVotes(
          { review_id: rId, voter_hash: vHash },
          { take: 1 }
        )
        return rows.length > 0
      },
      async createVote(rId, vHash) {
        await reviewsService.createReviewHelpfulVotes({
          review_id: rId,
          voter_hash: vHash,
          is_demo: false,
        })
      },
      async countVotes(rId) {
        const counts = await reviewsService.countHelpfulVotesByReviewIds([rId])
        return counts.get(rId) ?? 0
      },
    },
    reviewId,
    voterHash
  )

  if (issuedCookieValue) {
    res.setHeader(
      "Set-Cookie",
      buildVoterSetCookieHeader(issuedCookieValue, isSecureRequest(req.headers))
    )
  }

  res.setHeader("Cache-Control", "no-store")
  res.status(200).json({
    ok: true,
    review_id: reviewId,
    added: outcome.added,
    already_voted: outcome.already_voted,
    helpful_count: outcome.helpful_count,
    ...(issuedCookieValue ? { voter_cookie: issuedCookieValue } : {}),
  })
}

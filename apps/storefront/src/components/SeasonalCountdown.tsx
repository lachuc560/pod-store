"use client"

import { useEffect, useState } from "react"
import { computeCountdownParts, type CountdownParts } from "@/lib/home-visibility"
import styles from "@/app/page.module.css"

export interface SeasonalCountdownProps {
  endDate: string
  endDateLabel: string
  initialNowMs: number
}

export function SeasonalCountdown({
  endDate,
  endDateLabel,
  initialNowMs,
}: SeasonalCountdownProps) {
  const [parts, setParts] = useState<CountdownParts>(() =>
    computeCountdownParts(endDate, initialNowMs)
  )

  useEffect(() => {
    const update = () => {
      setParts(computeCountdownParts(endDate, Date.now()))
    }
    update()
    const id = window.setInterval(update, 30_000)
    return () => window.clearInterval(id)
  }, [endDate])

  if (!parts.active) {
    return null
  }

  return (
    <div className={styles.countdownWrap} data-testid="seasonal-countdown">
      <p className={styles.countdownCutoffLine}>
        <svg
          width={16}
          height={16}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={styles.countdownCutoffIcon}
          aria-hidden="true"
        >
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
        </svg>
        <span>{endDateLabel}</span>
      </p>
      <div
        className={styles.countdownRow}
        role="timer"
        aria-label={`Time left: ${parts.days} days, ${parts.hours} hours, ${parts.minutes} minutes`}
      >
        <span className={styles.countdownUnitBox}>
          <span className={styles.countdownUnitNum} data-testid="countdown-days">
            {parts.days}
          </span>
          <span className={styles.countdownUnitLabel}>{parts.days === 1 ? "day" : "days"}</span>
        </span>
        <span className={styles.countdownUnitBox}>
          <span className={styles.countdownUnitNum} data-testid="countdown-hours">
            {String(parts.hours).padStart(2, "0")}
          </span>
          <span className={styles.countdownUnitLabel}>{parts.hours === 1 ? "hr" : "hrs"}</span>
        </span>
        <span className={styles.countdownUnitBox}>
          <span className={styles.countdownUnitNum} data-testid="countdown-minutes">
            {String(parts.minutes).padStart(2, "0")}
          </span>
          <span className={styles.countdownUnitLabel}>{parts.minutes === 1 ? "min" : "mins"}</span>
        </span>
      </div>
    </div>
  )
}

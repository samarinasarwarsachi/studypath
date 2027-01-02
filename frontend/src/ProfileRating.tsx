import { useState } from "react";
import { Dots } from "./Dots";
import { ratingLevel } from "./shared";
import "./profile.css";

export type Rating = {
  rated: number;
  right?: number;
  pct: number | null;
  response_seconds?: number | null;
  status?: string;
  calculated_at?: string;
};

export function ReliabilityPill({ rating }: { rating: Rating | null | undefined }) {
  const { key, label } = ratingLevel(rating?.pct ?? null, rating?.rated ?? 0);
  const status = rating?.status || label;
  const text = key === "new" && rating?.rated
    ? `${status} · ${rating.rated} request${rating.rated === 1 ? "" : "s"}`
    : key === "none"
      ? status
      : `${rating?.pct ?? 0}% · ${status}`;

  return (
    <span className={`reliability-pill is-${key}`} aria-label={`Reliability: ${text}`}>
      {key !== "none" && (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {key === "low" ? (
            <>
              <path d="M12 3 22 20H2L12 3Z" />
              <path d="M12 9v4m0 3h.01" />
            </>
          ) : key === "new" ? (
            <>
              <path d="m12 3 1.4 5.6L19 10l-5.6 1.4L12 17l-1.4-5.6L5 10l5.6-1.4L12 3Z" />
              <path d="m19 15 .7 2.3L22 18l-2.3.7L19 21l-.7-2.3L16 18l2.3-.7L19 15Z" />
            </>
          ) : (
            <>
              <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" />
              <path d="m9 12 2 2 4-4" />
            </>
          )}
        </svg>
      )}
      <span>{text}</span>
    </span>
  );
}

const StarIcon = () => (
  <svg className="rating-card__star" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2.4l2.9 6.03 6.62.92-4.82 4.65 1.16 6.59L12 17.44l-5.86 3.15 1.16-6.59L2.48 9.35l6.62-.92L12 2.4Z" />
  </svg>
);

const RING_RADIUS = 72;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** The "Resource accuracy" card on my own profile and on other members' profiles. */
export function RatingCard({ rating, error, onRetry, sharing }: {
  rating: Rating | unknown;
  error?: unknown;
  onRetry?: () => void;
  /** Given on other members' profiles, where it tells whether it is worth asking them. */
  sharing?: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const data = rating && typeof rating === "object" && "rated" in rating ? (rating as Rating) : null;
  if (!data) {
    return (
      <section className="card rating-card" aria-label="Resource accuracy">
        <h2>Reliability rating</h2>
        {error ? (
          <>
            <p role="alert">Could not load the rating.</p>
            {onRetry && <button type="button" className="pill sm rating-card__retry" onClick={onRetry}>Retry</button>}
          </>
        ) : <p>Loading<Dots /></p>}
      </section>
    );
  }
  const { key, label } = ratingLevel(data.pct, data.rated);
  const judged = key === "high" || key === "mid" || key === "low" || key === "new";
  const ringValue = Math.max(0, Math.min(100, data.pct ?? 0));
  const strokeOffset = RING_CIRCUMFERENCE * (1 - ringValue / 100);
  return (
    <section className={`card rating-card is-${key}`} aria-label="Resource accuracy">
      <h2>Reliability rating</h2>
      {judged ? (
        <>
          <div
            className="rating-card__ring"
            role="img"
            aria-label={`${ringValue}% reliability`}
          >
            <svg className="rating-card__svg" viewBox="0 0 168 168" aria-hidden="true">
              <circle className="rating-card__track" cx="84" cy="84" r={RING_RADIUS} />
              <circle
                className="rating-card__progress"
                cx="84"
                cy="84"
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={strokeOffset}
              />
            </svg>
            <div className="rating-card__ring-inner">
              <StarIcon />
              <p className="rating-card__value">{ringValue}<span>%</span></p>
            </div>
          </div>
          <span className="rating-card__level">{data.status || label}</span>
        </>
      ) : (
        <>
          <div className="rating-card__ring is-empty" role="img" aria-label="Not rated yet">
            <svg className="rating-card__svg" viewBox="0 0 168 168" aria-hidden="true">
              <circle className="rating-card__track" cx="84" cy="84" r={RING_RADIUS} />
            </svg>
            <div className="rating-card__ring-inner"><StarIcon /></div>
          </div>
          <p className="rating-card__empty">{data.status || label}</p>
        </>
      )}
      <p className="rating-card__detail">
        {data.rated === 0
          ? "0 requests"
          : `${data.rated} request${data.rated === 1 ? "" : "s"}`}
      </p>
      {data.rated > 0 && (
        <>
          <button
            type="button"
            className="pill alt sm rating-card__details"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            {detailsOpen ? "Hide rating details" : "View rating details"}
          </button>
          {detailsOpen && (
            <p className="rating-card__breakdown">
              {(data.right ?? 0)} marked right · {data.rated - (data.right ?? 0)} marked wrong
            </p>
          )}
        </>
      )}
      {sharing !== undefined && (
        <p className={`rating-card__sharing${sharing ? " is-on" : ""}`}>
          {sharing ? "Sharing resources now" : "Not sharing right now"}
        </p>
      )}
    </section>
  );
}

import { Dots } from "./Dots";
import { ratingLevel } from "./shared";
import "./profile.css";

export type Rating = { rated: number; right: number; pct: number | null; response_seconds: number | null };

const duration = (seconds: number) => {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} d`;
};

/** The "Resource accuracy" card on my own profile and on other members' profiles. */
export function RatingCard({ rating, error, onRetry, sharing }: {
  rating: Rating | unknown;
  error?: unknown;
  onRetry?: () => void;
  /** Given on other members' profiles, where it tells whether it is worth asking them. */
  sharing?: boolean;
}) {
  const data = rating && typeof rating === "object" && "rated" in rating ? (rating as Rating) : null;
  if (!data) {
    return (
      <section className="card rating-card" aria-label="Resource accuracy">
        <h2>Resource accuracy</h2>
        {error ? (
          <>
            <p role="alert">Could not load the rating.</p>
            {onRetry && <button type="button" className="pill sm" onClick={onRetry}>Retry</button>}
          </>
        ) : <p>Loading<Dots /></p>}
      </section>
    );
  }
  const { key, label } = ratingLevel(data.pct, data.rated);
  const judged = key === "high" || key === "mid" || key === "low";
  return (
    <section className={`card rating-card is-${key}`} aria-label="Resource accuracy">
      <h2>Resource accuracy</h2>
      {judged ? (
        <>
          <p className="rating-card__value">{data.pct}<span>%</span></p>
          <div className="rating-card__bar" aria-hidden="true"><i style={{ width: `${data.pct}%` }} /></div>
          <span className="rating-card__level">{label}</span>
        </>
      ) : (
        <p className="rating-card__empty">{label}</p>
      )}
      <p className="rating-card__detail">
        {data.rated === 0
          ? "No shared file has been rated."
          : `${data.right} of ${data.rated} shared file${data.rated === 1 ? "" : "s"} marked right`}
      </p>
      {data.response_seconds !== null && (
        <p className="rating-card__detail">Usually sends within {duration(data.response_seconds)}</p>
      )}
      {sharing !== undefined && (
        <p className={`rating-card__sharing${sharing ? " is-on" : ""}`}>
          {sharing ? "Sharing resources now" : "Not sharing right now"}
        </p>
      )}
    </section>
  );
}

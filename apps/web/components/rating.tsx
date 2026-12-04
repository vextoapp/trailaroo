import { DEFAULT_LOCALE, t } from "@trailaroo/core/client";
import { Icon } from "./icon";

const oneDecimal = new Intl.NumberFormat(DEFAULT_LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A trail's average rating with its review count (docs/mockups `.rating`): star, number and count, read as one phrase. */
export function Rating({ avg, count }: { avg: number; count: number }) {
  const a = oneDecimal.format(avg);
  return (
    <span className="rating" role="img" aria-label={count === 1 ? t("card.ratingLabelOne", { avg: a }) : t("card.ratingLabel", { avg: a, count })}>
      <Icon id="i-star" small />
      {a} <span className="meta">({count})</span>
    </span>
  );
}

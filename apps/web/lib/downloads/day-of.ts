import { DEFAULT_LOCALE } from "@trailaroo/core/client";

/** The day a copy was saved, by the phone's clock: "29 December", with the year if it isn't this one. */
export const dayOf = (at: number): string => {
  const sameYear = new Date(at).getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "long", year: sameYear ? undefined : "numeric" }).format(at);
};

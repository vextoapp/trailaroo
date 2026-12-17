"use client";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import type { Split } from "@trailaroo/core/recording";
import { clock, paceText } from "@/lib/recorder/format";

const km = new Intl.NumberFormat(DEFAULT_LOCALE, { maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat(DEFAULT_LOCALE, { maximumFractionDigits: 0 });

/** One row per kilometre: time, pace, climb and descent (docs/mockups/summary.html). The last row may be part of a kilometre. */
export function SplitsTable({ splits }: { splits: Split[] }) {
  const doneM = splits.reduce((sum, s) => sum + s.distM, 0);
  return (
    <div style={{ overflowX: "auto" }}>
      <table>
        <caption className="visually-hidden">{rt("summary.splits.caption")}</caption>
        <thead>
          <tr>
            <th scope="col">{rt("summary.splits.km")}</th>
            <th scope="col">{rt("summary.splits.time")}</th>
            <th scope="col">{rt("summary.splits.pace")}</th>
            <th scope="col">{rt("summary.splits.climb")}</th>
            <th scope="col">{rt("summary.splits.descent")}</th>
          </tr>
        </thead>
        <tbody>
          {splits.map((s) => {
            const part = s.distM < 1000; // only the last split can be short
            return (
              <tr key={s.n}>
                <th scope="row">{part ? rt("summary.splits.last", { km: km.format(doneM / 1000), part: km.format(s.distM / 1000) }) : s.n}</th>
                <td>{clock(s.timeS)}</td>
                <td>{paceText(s.distM > 0 ? (s.timeS / s.distM) * 1000 : null)}</td>
                <td>{whole.format(s.gainM)}</td>
                <td>{whole.format(s.lossM)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

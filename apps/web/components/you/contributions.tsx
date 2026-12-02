"use client";
import { type ApiContribution, apiContributionsSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { contributionTitle, removeReason, say } from "@/lib/mod-text";

const AppealSheet = dynamic(() => import("./appeal-sheet"), { ssr: false });

const STATE: Record<string, { tone: "pending" | "live" | "removed"; icon: string }> = {
  pending: { tone: "pending", icon: "i-clock" },
  hidden: { tone: "pending", icon: "i-clock" },
  live: { tone: "live", icon: "i-check" },
  accepted: { tone: "live", icon: "i-check" },
  removed: { tone: "removed", icon: "i-alert" },
  rejected: { tone: "removed", icon: "i-alert" },
};

/** "Your contributions" on You (docs/mockups/profile.html): each post's status, why it was removed, and Appeal. */
export function Contributions() {
  const [items, setItems] = useState<ApiContribution[] | "error">();
  const [appealing, setAppealing] = useState<ApiContribution>();

  const load = useCallback(async () => {
    const res = await fetch("/v1/me/contributions", { cache: "no-store" }).catch(() => undefined);
    setItems(res?.ok ? apiContributionsSchema.parse(await res.json()) : "error");
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (items === undefined) return <p className="meta" aria-busy="true">{ct("contrib.loading")}</p>;
  if (items === "error") return <p className="notice">{ct("contrib.error")}</p>;
  if (!items.length) return <div className="card card-pad"><p className="meta">{ct("you.contributionsEmpty")}</p></div>;
  return (
    <>
      <ul className="rows">
        {items.map((c) => {
          const s = STATE[c.state] ?? { tone: "live" as const, icon: "i-check" };
          const label = say(`contrib.state.${c.state}`);
          const why = removeReason(c.removedReason);
          return (
            <li key={`${c.targetType}:${c.targetId}`} className="row">
              <span className="grow">
                <strong style={{ overflowWrap: "anywhere" }}>{contributionTitle(c)}</strong>
                <span className="status-line" data-state={s.tone}>
                  <Icon id={s.icon} small />
                  {why ? ct("contrib.removedBecause", { state: label, reason: why.toLowerCase() }) : label}
                </span>
                {c.removedNote && <span className="meta" style={{ overflowWrap: "anywhere" }}>“{c.removedNote}”</span>}
                {c.appeal && <span className="meta">{ct(`contrib.appeal.${c.appeal}`)}</span>}
              </span>
              {c.canAppeal && (
                <button type="button" className="btn" aria-label={ct("contrib.appealFor", { what: contributionTitle(c) })} onClick={() => setAppealing(c)}>
                  {ct("contrib.appeal")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {appealing && (
        <AppealSheet
          target={appealing}
          onClose={() => {
            setAppealing(undefined);
            void load();
          }}
        />
      )}
    </>
  );
}

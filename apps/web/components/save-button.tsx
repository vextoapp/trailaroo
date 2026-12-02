"use client";
import { t } from "@trailaroo/core/client";
import dynamic from "next/dynamic";
import { useState } from "react";
import { useSaved } from "@/lib/saved";
import { isSignedIn } from "@/lib/signed-in";

// Both sheets load on the first tap: Save buttons stay tiny in first-load JS.
const SaveSheet = dynamic(() => import("./save-sheet"), { ssr: false });
const SignInSheet = dynamic(() => import("./auth/sign-in-sheet"), { ssr: false });

/** Save a trail to Favourites and lists (docs/mockups/list.html). An icon button on cards, a labelled one on trail pages. */
export function SaveButton({ slug, name, labelled = false }: { slug: string; name: string; /** A labelled button (trail page); otherwise the heart on a card. */ labelled?: boolean }) {
  const on = useSaved(slug);
  const [sheet, setSheet] = useState<"save" | "sign-in">();
  const label = on ? t("save.saved", { name }) : t("save.save", { name });
  return (
    <>
      <button
        type="button"
        className={labelled ? "btn" : "heart"}
        data-save
        aria-pressed={on}
        aria-label={labelled ? undefined : label}
        onClick={(e) => {
          e.preventDefault();
          setSheet(isSignedIn() ? "save" : "sign-in");
        }}
      >
        <svg className="icon-s" aria-hidden="true"><use href={`/icons.svg#${on ? "i-saved-fill" : "i-saved"}`} /></svg>
        {labelled && t(on ? "nav.saved" : "save.label")}
      </button>
      {sheet === "save" && <SaveSheet slug={slug} name={name} onClose={() => setSheet(undefined)} />}
      {sheet === "sign-in" && <SignInSheet open reason="save" onClose={() => setSheet(undefined)} onSignedIn={() => setTimeout(() => setSheet("save"), 0)} />}
    </>
  );
}

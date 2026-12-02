"use client";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { isSignedIn } from "@/lib/signed-in";

// Loaded only when a link opens them: the trail page's "Suggest an edit" and "Report a problem" are plain #links.
const SuggestEditSheet = dynamic(() => import("./suggest-edit-sheet"), { ssr: false });
const ReportSheet = dynamic(() => import("./report-sheet"), { ssr: false });
const SignInSheet = dynamic(() => import("@/components/auth/sign-in-sheet"), { ssr: false });

type Open = "suggest-edit" | "report-problem" | "report-description";
const OPENS: readonly string[] = ["suggest-edit", "report-problem", "report-description"];

/** Opens the edit and report sheets from #suggest-edit, #report-problem and #report-description (sign-in first). */
export function HashSheets({ slug, description, descriptionId, osmEditUrl }: { slug: string; description: string; descriptionId?: string; osmEditUrl: string }) {
  const [open, setOpen] = useState<Open>();
  const [signIn, setSignIn] = useState<Open>();
  useEffect(() => {
    const check = () => {
      const h = location.hash.slice(1);
      if (!OPENS.includes(h)) return;
      history.replaceState(null, "", location.pathname + location.search);
      if (isSignedIn()) setOpen(h as Open);
      else setSignIn(h as Open);
    };
    check();
    window.addEventListener("hashchange", check);
    return () => window.removeEventListener("hashchange", check);
  }, []);
  const close = () => setOpen(undefined);
  return (
    <>
      {open === "suggest-edit" && <SuggestEditSheet slug={slug} description={description} osmEditUrl={osmEditUrl} onClose={close} />}
      {open === "report-problem" && <ReportSheet target={{ type: "trail", id: slug }} onClose={close} />}
      {open === "report-description" && descriptionId && <ReportSheet target={{ type: "description", id: descriptionId }} onClose={close} />}
      {signIn && (
        <SignInSheet
          open
          reason="report"
          onClose={() => setSignIn(undefined)}
          onSignedIn={() => {
            const next = signIn;
            setTimeout(() => setOpen(next), 0);
          }}
        />
      )}
    </>
  );
}

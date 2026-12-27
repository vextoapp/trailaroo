import { APP_NAME, t } from "@trailaroo/core";
import type { Metadata } from "next";

export const metadata: Metadata = { title: t("privacy.title"), alternates: { canonical: "/privacy" } };

/** What we count and keep (docs/mockups/privacy.html). */
export default function Privacy() {
  return (
    <main id="main" className="app-main" style={{ maxWidth: "60ch" }}>
      <h1>{t("privacy.title")}</h1>
      <p>{t("privacy.intro", { app: APP_NAME })}</p>
      <h2>{t("privacy.visits")}</h2>
      <p>{t("privacy.visitsBody")}</p>
      <h2>{t("privacy.errors")}</h2>
      <p>{t("privacy.errorsBody")}</p>
      <h2>{t("privacy.account")}</h2>
      <p>{t("privacy.accountBody")}</p>
      <h2>{t("privacy.device")}</h2>
      <p>{t("privacy.deviceBody")}</p>
    </main>
  );
}

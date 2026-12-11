"use client";

import { DEFAULT_LOCALE, t } from "@trailaroo/core/client";
import { useEffect } from "react";
import "./globals.css";

/** Last-resort error page: it replaces the root layout when a page crashes, and reports the crash to Sentry. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    void import("@/lib/sentry-browser").then(({ captureException }) => captureException(error));
  }, [error]);

  return (
    <html lang={DEFAULT_LOCALE}>
      <body>
        <main id="main" className="app-main">
          <div className="notice" data-severity="warning" role="alert">
            <div>
              <h1 style={{ fontSize: "var(--step-1)" }}>{t("error.title")}</h1>
              <p>{t("error.body")}</p>
            </div>
            <div className="actions">
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                {t("error.retry")}
              </button>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}

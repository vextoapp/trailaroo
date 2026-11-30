"use client";
import { t } from "@trailaroo/core/client";
import { useState } from "react";
import { Icon } from "./icon";

/** Opens the system share sheet where there is one; otherwise copies the link and says so. The label comes from the server. */
export function ShareButton({ title, url, label }: { title: string; url: string; label: string }) {
  const [status, setStatus] = useState<"" | "share.copied" | "share.copyFailed">("");
  const share = async () => {
    setStatus(""); // cleared first, so copying again is announced again
    if (navigator.share) {
      await navigator.share({ title, url }).catch(() => {}); // closing the sheet rejects; nothing to tell
      return;
    }
    await navigator.clipboard.writeText(url).then(() => setStatus("share.copied"), () => setStatus("share.copyFailed"));
  };
  return (
    <>
      <button type="button" className="btn" onClick={share}><Icon id="i-share" small />{label}</button>
      <span className="meta share-status" role="status">{status && t(status)}</span>
    </>
  );
}

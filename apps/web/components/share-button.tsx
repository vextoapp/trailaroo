"use client";
import { t } from "@trailaroo/core/client";
import { useState } from "react";
import { Icon } from "./icon";

/** Opens the system share sheet where there is one; otherwise copies the link and says so. The label comes from the server. */
export function ShareButton({ title, url, label }: { title: string; url: string; label: string }) {
  const [status, setStatus] = useState<"" | "share.copied" | "share.copyFailed">("");
  const share = async () => {
    setStatus(""); // cleared first, so copying again is announced again
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return; // closing the sheet; nothing to tell
    }
    try {
      await navigator.clipboard.writeText(url); // a missing clipboard throws too
      setStatus("share.copied");
    } catch {
      setStatus("share.copyFailed");
    }
  };
  return (
    <>
      <button type="button" className="btn" onClick={share}><Icon id="i-share" small />{label}</button>
      <span className="meta share-status" role="status">{status && t(status)}</span>
    </>
  );
}

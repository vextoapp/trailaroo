"use client";
import { APP_NAME } from "@trailaroo/core/client";
import { ot } from "@trailaroo/core/offline-i18n";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { WithAppName } from "./app-name";

/** In a browser on an iPhone, before downloading any trail that isn't on this phone yet: what's kept there isn't in the installed app, and Safari can clear it. `many`: it's about several. */
export function IosGuide({ open, many = false, onClose, onAnyway }: { open: boolean; many?: boolean; onClose: () => void; onAnyway: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title={ot("dl.guide.title")}>
      <div className="dl-guide">
        <p><WithAppName words={ot(many ? "dl.guide.bodyMany" : "dl.guide.body", { app: APP_NAME })} /></p>
        <button type="button" className="btn" onClick={onAnyway}>{ot("dl.guide.anyway")}</button>
      </div>
    </Sheet>
  );
}

/** The same inside the Save sheet (docs/mockups/list.html). */
export function IosGuideNote({ onAnyway }: { onAnyway: () => void }) {
  return (
    <div className="notice dl-guide" role="note">
      <Icon id="i-info" />
      <div><strong>{ot("dl.guide.title")}</strong><br /><WithAppName words={ot("dl.guide.body", { app: APP_NAME })} /></div>
      <div className="actions"><button type="button" className="btn" onClick={onAnyway}>{ot("dl.guide.anyway")}</button></div>
    </div>
  );
}

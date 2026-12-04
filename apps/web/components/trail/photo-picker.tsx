"use client";
import type { ApiUpload } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { useEffect, useId, useRef, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { outbox } from "@/lib/outbox";
import { ACCEPT, type UploadError, uploadPhoto } from "@/lib/photo-upload";

export type Picked = {
  localId: string;
  file: File;
  preview: string;
  status: "uploading" | "done" | "failed";
  error?: UploadError;
  upload?: ApiUpload;
  altText: string;
  license: "CC-BY-SA-4.0" | "CC-BY-4.0";
  pin: boolean;
};
type Props = { slug: string; value: Picked[]; onChange: (update: (all: Picked[]) => Picked[]) => void };
type Key = Parameters<typeof ct>[0];

export const MAX_PHOTOS = 5;
const ERRORS: Record<UploadError, Key> = {
  too_large: "photos.tooLarge",
  unsupported_type: "photos.wrongType",
  unreadable: "photos.wrongType",
  photos_unavailable: "photos.unavailable",
  offline: "photos.offline",
  failed: "photos.failed",
};

/** Photos for a review (docs/mockups/review.html): uploads start on pick, so they're done by the time the text is. */
export function PhotoPicker({ slug, value, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<string>();
  const hintId = useId();
  const editing = value.find((p) => p.localId === open);

  // Object URLs are freed when a photo is removed or the picker goes away.
  const previews = useRef(new Set<string>());
  useEffect(() => () => {
    for (const url of previews.current) URL.revokeObjectURL(url);
  }, []);

  const start = (p: Picked) => {
    onChange((all) => all.map((x) => (x.localId === p.localId ? { ...x, status: "uploading", error: undefined } : x)));
    void uploadPhoto(p.file, slug).then((res) =>
      onChange((all) =>
        all.map((x) => {
          if (x.localId !== p.localId) return x;
          if ("error" in res) return { ...x, status: "failed", error: res.error };
          return { ...x, status: "done", upload: res, altText: x.altText || res.altText };
        }),
      ),
    );
  };

  const pick = (files: FileList | null) => {
    const room = MAX_PHOTOS - value.length;
    const added: Picked[] = [...(files ?? [])].slice(0, room).map((file) => {
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      return { localId: crypto.randomUUID(), file, preview, status: "uploading", altText: "", license: "CC-BY-SA-4.0", pin: false };
    });
    onChange((all) => [...all, ...added]);
    for (const p of added) start(p);
    if (input.current) input.current.value = "";
  };

  const update = (patch: Partial<Picked>) => onChange((all) => all.map((x) => (x.localId === open ? { ...x, ...patch } : x)));
  const remove = () => {
    if (editing) {
      URL.revokeObjectURL(editing.preview);
      previews.current.delete(editing.preview);
      // Delete the upload too, so a photo picked by mistake doesn't linger on the server.
      const id = editing.upload?.id;
      if (id) void outbox().enqueue({ method: "DELETE", path: `/v1/photos/${id}` });
    }
    onChange((all) => all.filter((x) => x.localId !== open));
    setOpen(undefined);
  };
  const failure = value.find((p) => p.status === "failed")?.error;

  return (
    <div className="field">
      <span>
        {ct("photos.label")} <span className="meta">{ct("photos.limit")}</span>
      </span>
      <div className="photo-picks">
        {value.map((p) => (
          <button
            key={p.localId}
            type="button"
            className="photo-pick"
            aria-label={p.altText ? ct("photos.detailsFor", { alt: p.altText }) : ct("photos.detailsUntitled")}
            onClick={() => (p.status === "failed" ? start(p) : setOpen(p.localId))}
          >
            {/* biome-ignore lint/performance/noImgElement: a local preview of the person's own file, not a hosted image */}
            <img src={p.preview} alt="" width={88} height={88} />
            {p.status === "uploading" && <span className="progress" style={{ width: "60%" }} aria-hidden="true" />}
            {p.status === "failed" && <span className="visually-hidden">{ct("photos.failed")}</span>}
          </button>
        ))}
        {value.length < MAX_PHOTOS && (
          <label className="photo-add">
            <Icon id="i-camera" />
            {ct("photos.add")}
            <input ref={input} type="file" accept={ACCEPT} multiple className="visually-hidden" aria-label={ct("photos.addLabel")} aria-describedby={hintId} onChange={(e) => pick(e.target.files)} />
          </label>
        )}
      </div>
      <p className="hint meta" id={hintId}>{ct("photos.privacy")}</p>
      {failure && (
        <p className="status-line" data-state="removed" role="alert">
          {ct(ERRORS[failure])}
        </p>
      )}

      <Sheet open={Boolean(editing)} onClose={() => setOpen(undefined)} title={ct("photos.details")} foot={<button type="button" className="btn btn-primary" onClick={() => setOpen(undefined)}>{ct("photos.done")}</button>}>
        {editing && (
          <>
            {/* biome-ignore lint/performance/noImgElement: a local preview of the person's own file */}
            <img src={editing.preview} alt="" style={{ borderRadius: "var(--radius-s)", maxHeight: 180, width: "100%", objectFit: "cover" }} />
            <label className="field">
              <span>{ct("photos.alt")}</span>
              <input type="text" name="alt" maxLength={250} value={editing.altText} onChange={(e) => update({ altText: e.target.value })} aria-describedby="alt-hint" />
              {editing.upload?.altSuggested && editing.altText === editing.upload.altText && (
                <span id="alt-hint" className="hint">{ct("photos.altSuggested")}</span>
              )}
            </label>
            <fieldset className="field">
              <legend>{ct("photos.licence")}</legend>
              <div className="chips wrap">
                <button type="button" className="chip" aria-pressed={editing.license === "CC-BY-SA-4.0"} onClick={() => update({ license: "CC-BY-SA-4.0" })}>{ct("photos.ccbysa")}</button>
                <button type="button" className="chip" aria-pressed={editing.license === "CC-BY-4.0"} onClick={() => update({ license: "CC-BY-4.0" })}>{ct("photos.ccby")}</button>
              </div>
              <p className="hint meta">{ct("photos.licenceHint")}</p>
            </fieldset>
            <label className="row" style={{ padding: 0 }}>
              <span className="grow">
                <strong>{ct("photos.pin")}</strong>
                <span className="meta">{ct("photos.pinHint")}</span>
              </span>
              <input className="switch" type="checkbox" role="switch" aria-checked={editing.pin} checked={editing.pin} onChange={(e) => update({ pin: e.target.checked })} />
            </label>
            <button type="button" className="btn btn-danger" onClick={remove}>{ct("photos.remove")}</button>
          </>
        )}
      </Sheet>
    </div>
  );
}

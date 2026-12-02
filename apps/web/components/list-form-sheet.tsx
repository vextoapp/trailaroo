"use client";
import { type ApiList, apiListSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { sendAndWait } from "@/lib/send";

type Props = { open: boolean; onClose: () => void; onSaved: (list: ApiList) => void; editing?: ApiList };
type Visibility = ApiList["visibility"];
type Key = Parameters<typeof ct>[0];

/** New list or Edit list (docs/mockups/list.html). */
export default function ListFormSheet({ open, onClose, onSaved, editing }: Props) {
  const [name, setName] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [visibility, setVisibility] = useState<Visibility>(editing?.visibility ?? "private");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();
  const favourites = editing?.system === "favourites";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!favourites && !name.trim()) return;
    setBusy(true);
    setError(undefined);
    const body = favourites ? { visibility } : { name: name.trim(), description: description.trim() || undefined, visibility };
    const res = await sendAndWait(editing ? { method: "PATCH", path: `/v1/lists/${editing.id}`, body } : { method: "POST", path: "/v1/lists", body });
    setBusy(false);
    if (res === "queued") return setError("save.offline");
    if (!res.ok) return setError(res.error === "text_not_allowed" ? "list.error.text_not_allowed" : "list.error.generic");
    const list = apiListSchema.safeParse(res.body);
    if (!list.success) return setError("list.error.generic");
    onSaved(list.data);
  };

  const option = (v: Visibility, label: Key, hint?: Key) => (
    <li>
      <label className="row">
        <input type="radio" name="visibility" checked={visibility === v} onChange={() => setVisibility(v)} />
        <span className="grow">
          <strong>{ct(label)}</strong>
          {hint && <span className="meta">{ct(hint)}</span>}
        </span>
      </label>
    </li>
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={ct(editing ? "list.edit" : "list.new")}
      foot={
        <button type="submit" form="list-form" className="btn btn-primary" disabled={busy}>
          {ct(editing ? "list.save" : "list.create")}
        </button>
      }
    >
      <form id="list-form" onSubmit={submit} style={{ display: "grid", gap: "var(--space-4)" }}>
        {!favourites && (
          <>
            <label className="field">
              <span>{ct("list.name")}</span>
              <input type="text" name="name" required maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>{ct("list.description")} <span className="meta">{ct("write.optional")}</span></span>
              <textarea name="description" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </>
        )}
        <fieldset className="field">
          <legend>{ct("list.who")}</legend>
          <ul className="rows">
            {option("private", "list.private")}
            {option("link", "list.link", "list.linkHint")}
            {option("public", "list.public", "list.publicHint")}
          </ul>
        </fieldset>
        {error && (
          <p className="status-line" data-state="removed" role="alert">
            {ct(error)}
          </p>
        )}
      </form>
    </Sheet>
  );
}

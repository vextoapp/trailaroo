"use client";
import { type ApiListDetail, apiListDetailSchema } from "@trailaroo/core/api";
import { formatClimb, formatDistance } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { TrailCard } from "@/components/trail-card";
import { trailCount, visibilityLabel } from "@/lib/list-text";

const ListFormSheet = dynamic(() => import("@/components/list-form-sheet"), { ssr: false });

/** One list (docs/mockups/list.html): yours, public, or shared with you by link. */
export function ListView({ id }: { id: string }) {
  const [data, setData] = useState<ApiListDetail | "missing">();
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const token = new URLSearchParams(location.search).get("token");
    const res = await fetch(`/v1/lists/${id}${token ? `?token=${encodeURIComponent(token)}` : ""}`, { cache: "no-store" }).catch(() => undefined);
    if (!res?.ok) return setData("missing");
    const parsed = apiListDetailSchema.safeParse(await res.json());
    setData(parsed.success ? parsed.data : "missing");
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return <p className="meta" aria-busy="true">…</p>;
  if (data === "missing") return <p className="notice">{ct("list.notFound")}</p>;
  const { list, owner, mine, trails } = data;
  const listUrl = `${location.origin}/lists/${list.id}`;
  const shareUrl = list.visibility === "link" && list.linkToken ? `${listUrl}?token=${list.linkToken}` : listUrl;

  return (
    <>
      <div style={{ display: "grid", gap: "var(--space-2)", maxWidth: "64ch" }}>
        <p><Link href="/saved">{ct("saved.title")}</Link></p>
        <h1 style={{ overflowWrap: "anywhere" }}>{list.system ? ct("saved.favourites") : list.name}</h1>
        {list.description && <p style={{ overflowWrap: "anywhere" }}>{list.description}</p>}
        <p className="meta">
          {trailCount(list.count)} · {ct("list.by", { name: owner.name })} · {visibilityLabel(list.visibility)}
        </p>
        {mine && (
          <div className="actions">
            {list.visibility !== "private" && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(shareUrl).then(() => setCopied(true));
                }}
              >
                <Icon id="i-share" small />
                {ct("list.copyLink")}
              </button>
            )}
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              <Icon id="i-edit" small />
              {ct("list.edit")}
            </button>
          </div>
        )}
        <p className="meta" role="status">{copied ? ct("list.copied") : ""}</p>
      </div>
      <section className="section" aria-label={list.name}>
        {trails.length ? (
          <div className="card-grid">
            {trails.map((t) => (
              <TrailCard key={t.slug} trail={t} meta={[formatDistance(t.lengthM), t.gainM !== null && formatClimb(t.gainM)].filter(Boolean).join(" · ")} />
            ))}
          </div>
        ) : (
          <p className="meta">{ct("list.empty")}</p>
        )}
      </section>
      {editing && (
        <ListFormSheet
          open
          editing={list}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      )}
    </>
  );
}

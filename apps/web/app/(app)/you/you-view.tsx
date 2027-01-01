"use client";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { Contributions } from "@/components/you/contributions";
import { authClient } from "@/lib/auth-client";
import { markSignedIn, nameAccount, sessionEpoch } from "@/lib/signed-in";
import { useLazy } from "@/lib/use-lazy";

const SignInSheet = dynamic(() => import("@/components/auth/sign-in-sheet"), { ssr: false });
const EditProfileSheet = dynamic(() => import("@/components/you/edit-profile-sheet"), { ssr: false });
const DeleteAccountSheet = dynamic(() => import("@/components/you/delete-account-sheet"), { ssr: false });
// The logbook reads the phone's recordings: the recorder, Dexie and the record strings load only with it.
// Its space is kept while it loads, so the sections below don't jump.
const Logbook = dynamic(() => import("@/components/you/logbook").then((m) => m.Logbook), { ssr: false, loading: () => <div className="logbook-slot" /> });
// Reads the phone's downloads, so it loads like the logbook. Its place is kept.
// If it can't load, only the row is missing, and it's tried again when signal comes back.
const loadStorageRow = () => import("@/components/downloads/storage-row");
const always = () => true;
const DeletionCancelled = dynamic(() => import("@/components/you/deletion-cancelled").then((m) => m.DeletionCancelled), { ssr: false });
const WaitingWrites = dynamic(() => import("@/components/you/waiting-writes").then((m) => m.WaitingWrites), { ssr: false });

type Me = { id: string; name: string; handle: string; image: string | null; trustLevel: number; role: "member" | "steward" | "staff" };
type State = { kind: "loading" } | { kind: "signed-out" } | { kind: "signed-in"; me: Me } | { kind: "offline" };
type Note = "you.signedInLink" | "you.linkError" | "auth.passkeyOffer.added" | "auth.error.passkey" | "profile.saved" | "data.exportFailed" | "delete.done";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

/** The You tab: sign in, or who you are, your contributions and account (docs/mockups/profile.html). */
export function YouView() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [sheet, setSheet] = useState<"sign-in" | "edit" | "delete">();
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState<Note>();
  const StorageRow = useLazy(loadStorageRow, always);
  const storageRow = StorageRow && StorageRow !== "none" ? <StorageRow /> : <div className="row" />;

  const load = useCallback(async () => {
    try {
      let asOf: string;
      let res: Response;
      let me: Me | undefined;
      do {
        asOf = sessionEpoch();
        res = await fetch("/v1/me", { cache: "no-store" });
        me = res.ok ? ((await res.json()) as Me) : undefined;
      } while (sessionEpoch() !== asOf); // someone signed in or out in another tab meanwhile: ask who it is now
      if (me) {
        nameAccount(asOf, me.id);
        setState({ kind: "signed-in", me });
      } else {
        markSignedIn(false);
        setState({ kind: "signed-out" });
      }
    } catch {
      setState({ kind: "offline" });
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.has("signed-in")) {
      markSignedIn(true); // back from Google or an emailed link: a new session, maybe someone else's
      setNote("you.signedInLink");
    }
    if (params.has("sign-in-error") || params.has("error")) setNote("you.linkError");
    if (params.size) history.replaceState(null, "", "/you");
    void load();
  }, [load]);

  const signOut = async () => {
    // Recording uploads still waiting must not go out under the next person to sign in here; the phone keeps them.
    // Loaded now, so Dexie stays out of this page's first load.
    await import("@/lib/outbox").then((m) => m.dropRecordingWrites(m.outbox())).catch(() => {});
    await authClient.signOut();
    markSignedIn(false);
    // A fresh page drops everything kept in memory for this member: Lighthouse's identity and the saved-trail cache.
    location.replace("/you");
  };
  // The export is a download of everything this person made; the file is built by the API.
  const download = async () => {
    setExporting(true);
    try {
      const res = await fetch("/v1/me/export", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: `trailaroo-${state.kind === "signed-in" ? state.me.handle : "data"}.json` });
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setNote("data.exportFailed");
    }
    setExporting(false);
  };
  const addPasskey = async () => {
    const res = await authClient.passkey.addPasskey();
    setNote(res?.error ? "auth.error.passkey" : "auth.passkeyOffer.added");
  };

  return (
    <>
      <h1 id="you-h" className="visually-hidden" tabIndex={-1}>{ct("you.title")}</h1>
      {note && (
        <p className="status-line" data-state={note === "you.linkError" || note === "auth.error.passkey" || note === "data.exportFailed" ? "removed" : "live"} role="status" style={{ marginBottom: "var(--space-4)" }}>
          {ct(note)}
        </p>
      )}
      {state.kind === "loading" && <p className="meta" aria-busy="true">…</p>}
      {state.kind === "offline" && <p className="notice">{ct("auth.error.offline")}</p>}
      {state.kind === "signed-out" && (
        <section className="card card-pad" style={{ display: "grid", gap: "var(--space-4)", maxWidth: "60ch" }}>
          <p>{ct("you.signedOut")}</p>
          <div>
            <button type="button" className="btn btn-primary" onClick={() => setSheet("sign-in")}>{ct("auth.signIn")}</button>
          </div>
        </section>
      )}
      {/* Hikes recorded on this phone show signed out and offline too. Signing in mounts the signed-in one, which also loads the account's. */}
      {(state.kind === "offline" || state.kind === "signed-out") && (
        <div className="section">
          <Logbook />
          <WaitingWrites />
          <ul className="rows storage-alone"><li>{storageRow}</li></ul>
        </div>
      )}
      {state.kind === "signed-in" && (
        <>
          <DeletionCancelled key={state.me.id} account={state.me.id} />
          <div className="profile-head">
            <span className="avatar l" aria-hidden="true">{initials(state.me.name)}</span>
            <div className="who">
              <p className="display" style={{ fontSize: "var(--step-3)", overflowWrap: "anywhere" }}>{state.me.name}</p>
              <p className="meta">
                {ct("you.handle", { handle: state.me.handle })} · {state.me.role === "member" ? ct(`you.level.${Math.min(state.me.trustLevel, 2) as 0 | 1 | 2}`) : ct(`you.role.${state.me.role}`)}
              </p>
            </div>
          </div>
          <div className="actions" style={{ marginTop: "var(--space-4)" }}>
            <button type="button" className="btn" onClick={() => setSheet("edit")}>{ct("profile.edit")}</button>
            <Link className="btn btn-quiet" href={`/u/${state.me.handle}`} prefetch={false}>{ct("profile.view")}</Link>
          </div>
          <div className="settings section">
            <Logbook />
            <WaitingWrites />
            <section aria-labelledby="contrib-h">
              <h2 id="contrib-h">{ct("you.contributions")}</h2>
              <Contributions key={state.me.id} />
              {state.me.trustLevel === 0 && state.me.role === "member" && <p className="meta" style={{ marginTop: "var(--space-2)" }}>{ct("you.newMemberNote")}</p>}
            </section>
            <section aria-labelledby="acct-h">
              <h2 id="acct-h">{ct("you.account")}</h2>
              <ul className="rows">
                {state.me.role !== "member" && (
                  <li>
                    <Link className="row" href="/moderation" prefetch={false}>
                      <Icon id="i-shield" />
                      <span className="grow"><strong>{ct("mod.link")}</strong><span className="meta">{ct("mod.linkMeta")}</span></span>
                      <Icon id="i-chevron" />
                    </Link>
                  </li>
                )}
                <li>
                  <button type="button" className="row" onClick={addPasskey}>
                    <Icon id="i-key" />
                    <span className="grow"><strong>{ct("you.addPasskey")}</strong><span className="meta">{ct("you.addPasskeyMeta")}</span></span>
                  </button>
                </li>
                <li>
                  <button type="button" className="row" onClick={signOut}>
                    <span className="grow"><strong>{ct("you.signOut")}</strong></span>
                  </button>
                </li>
                <li>{storageRow}</li>
              </ul>
            </section>
            <section aria-labelledby="data-h">
              <h2 id="data-h">{ct("data.heading")}</h2>
              <ul className="rows">
                <li>
                  <button type="button" className="row" onClick={download} disabled={exporting}>
                    <Icon id="i-export" />
                    <span className="grow"><strong>{exporting ? ct("data.exporting") : ct("data.export")}</strong><span className="meta">{ct("data.exportMeta")}</span></span>
                  </button>
                </li>
                <li>
                  <button type="button" className="row" onClick={() => setSheet("delete")}>
                    <Icon id="i-close" className="danger-text" />
                    <span className="grow"><strong className="danger-text">{ct("data.delete")}</strong><span className="meta">{ct("data.deleteMeta")}</span></span>
                  </button>
                </li>
              </ul>
            </section>
          </div>
        </>
      )}
      <SignInSheet open={sheet === "sign-in"} onClose={() => setSheet(undefined)} onSignedIn={load} />
      {sheet === "edit" && state.kind === "signed-in" && (
        <EditProfileSheet
          name={state.me.name}
          handle={state.me.handle}
          onClose={() => setSheet(undefined)}
          onSaved={(p) => {
            setSheet(undefined);
            setState({ kind: "signed-in", me: { ...state.me, name: p.name, handle: p.handle } });
            setNote("profile.saved");
          }}
        />
      )}
      {sheet === "delete" && state.kind === "signed-in" && (
        <DeleteAccountSheet
          account={state.me.id}
          onClose={() => setSheet(undefined)}
          onCancelled={() => {
            setSheet(undefined);
            document.getElementById("you-h")?.focus();
            void load();
          }}
          onDeleted={() => {
            setSheet(undefined);
            void import("@/lib/outbox").then((m) => m.dropWritesOf(state.me.id)).catch(() => {});
            markSignedIn(false);
            setState({ kind: "signed-out" });
            setNote("delete.done");
          }}
        />
      )}
    </>
  );
}

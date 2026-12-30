"use client";
import { ot } from "@trailaroo/core/offline-i18n";
import { type ReactNode, useEffect, useRef, useState } from "react";
import * as z from "zod/mini";
import { Icon } from "@/components/icon";
import { osmIdOf } from "@/lib/downloads/db";
import { StatusLine } from "./download-state";

/** On weak signal a request can hang without failing. */
const LIMIT_MS = 10_000;
/** How many show before "Show all". */
const FIRST = 5;

const slugsSchema = z.array(z.string());
const namesSchema = z.object({ features: z.array(z.object({ properties: z.object({ slug: z.string(), name: z.string() }) })) });

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(LIMIT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/** Trail names by OSM number, which stays when a trail is renamed. The app keeps this list, so it's there with no signal. */
export function useTrailNames(wanted: boolean): Map<number, string> | undefined {
  const [names, setNames] = useState<Map<number, string>>();
  useEffect(() => {
    if (!wanted || names) return;
    let live = true;
    getJson("/trails.geojson")
      .then((list) => new Map(namesSchema.parse(list).features.map(({ properties: { slug, name } }) => [osmIdOf(slug), name])))
      .catch((error) => {
        console.error("downloads", error);
        return new Map<number, string>(); // names are made from the addresses then
      })
      .then((found) => live && setNames(found));
    return () => {
      live = false;
    };
  }, [wanted, names]);
  return names;
}

/** The trails the signed-in person has saved, on any device. `account` changes when that should be asked again; without one, nothing is asked. */
export function useSavedTrails(account: unknown): { slugs?: string[]; failed: boolean; retry: () => void } {
  const [found, setFound] = useState<{ slugs?: string[]; failed: boolean }>({ failed: false });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    void tries;
    if (!account) return setFound({ failed: false });
    let live = true;
    getJson("/v1/me/saved", { cache: "no-store" })
      .then((slugs) => live && setFound({ slugs: slugsSchema.parse(slugs), failed: false }))
      .catch((error) => {
        console.error("downloads", error);
        if (live) setFound(({ slugs }) => ({ slugs, failed: !slugs }));
      });
    return () => {
      live = false;
    };
  }, [account, tries]);
  return { ...found, retry: () => setTries((n) => n + 1) };
}

/** For something that can go: if it has focus then, focus moves to what `next` finds, else to the Downloads heading. */
export type KeepFocus = (next?: () => HTMLElement | null | undefined) => (el: HTMLElement | null) => () => void;

type Props = {
  trails: { slug: string; name: string }[];
  /** Ones that were asked for and couldn't even be written down. */
  lost: string[];
  onDownload: (slugs: string[]) => void;
  keepFocus: KeepFocus;
};

/** Saved on another device or before downloads were on, so without a copy here (docs/mockups/saved.html). */
export function NotOnPhone({ trails, lost, onDownload, keepFocus }: Props) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const more = useRef(false);
  useEffect(() => {
    if (all && more.current) list.current?.querySelectorAll("li")[FIRST]?.focus();
    more.current = false;
  }, [all]);
  const shown = all ? trails : trails.slice(0, FIRST);
  return (
    <Group action={<button type="button" className="btn" ref={keepFocus()} onClick={() => onDownload(trails.map(({ slug }) => slug))}>{ot("dl.downloadAll")}</button>}>
      <ul className="rows" ref={list}>
        {shown.map(({ slug, name }, i) => (
          <li key={slug} className="row" tabIndex={i === FIRST ? -1 : undefined} ref={keepFocus(() => [...(list.current?.querySelectorAll("button") ?? [])].at(Math.min(i, shown.length - 2)))}>
            <div className="grow dl">
              <strong>{name}</strong>
              {lost.includes(slug) && <StatusLine icon="i-alert" words={ot("dl.failedLine")} />}
            </div>
            <button type="button" className="btn" aria-label={ot("dl.downloadName", { name })} onClick={() => onDownload([slug])}><Icon id="i-download" small />{ot("dl.download")}</button>
          </li>
        ))}
      </ul>
      {trails.length > FIRST && !all && (
        <div><button type="button" className="btn btn-quiet" ref={keepFocus()} onClick={() => { more.current = true; setAll(true); }}>{ot("dl.showAll")}</button></div>
      )}
    </Group>
  );
}

export function NotOnPhoneFailed({ onRetry, keepFocus }: { onRetry: () => void } & Pick<Props, "keepFocus">) {
  return (
    <Group>
      <p>{ot("dl.elsewhereFailed")}</p>
      <div><button type="button" className="btn" ref={keepFocus(() => document.getElementById("nh-h"))} onClick={onRetry}>{ot("dl.tryAgain")}</button></div>
    </Group>
  );
}

function Group({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <section className="group" aria-labelledby="nh-h">
      <div className="section-head"><h3 id="nh-h" tabIndex={-1}>{ot("dl.elsewhere")}</h3>{action}</div>
      {children}
    </section>
  );
}

"use client";
import dynamic from "next/dynamic";

/** Keeps the recorder, Dexie, MapLibre and the record strings out of every other page's JavaScript (CLAUDE.md > Performance budget). */
export const LazyRecord = dynamic(() => import("./record-screen"), { ssr: false });

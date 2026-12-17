"use client";
import { useEffect } from "react";
import { useRecordingFlag } from "@/lib/recorder/recording-flag";

/**
 * While the recording flag is set (a recording is open on this phone), loads the recorder on whatever page this is,
 * so the screen stays on and a reload resumes recording. Nothing loads when no recording is open.
 */
export function RecordingKeeper() {
  const recording = useRecordingFlag();
  useEffect(() => {
    if (!recording) return;
    let stop = () => {};
    let live = true;
    void import("@/lib/recorder/recording-keeper").then((m) => {
      if (live) stop = m.keepRecording();
    });
    return () => {
      live = false;
      stop();
    };
  }, [recording]);
  return null;
}

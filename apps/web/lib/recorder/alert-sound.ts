// The off-route alert: two short tones and a buzz. Made with Web Audio, so there's no sound file to load offline.
let audio: AudioContext | undefined;

/** Call in the Start button's tap handler: browsers only let a page make sound after a tap. Safe to call again. */
export function unlockAudio(): void {
  if (typeof AudioContext === "undefined") return;
  try {
    audio ??= new AudioContext();
    void audio.resume().catch(() => {});
  } catch (e) {
    console.error("alert sound", e); // the banner and the buzz still work
  }
}

/**
 * After a reload nobody taps Start, so the first tap anywhere on the page does instead. Returns the function that stops waiting.
 */
export function unlockOnTap(): () => void {
  document.addEventListener("click", unlockAudio, { once: true });
  return () => document.removeEventListener("click", unlockAudio);
}

/** Call when the recording ends, so the phone doesn't keep its sound hardware awake for nothing. */
export function closeAudio(): void {
  void audio?.close().catch(() => {});
  audio = undefined;
}

/** One tone: `freq` Hz, `at` seconds from now. The short fades stop it clicking. */
function tone(ctx: AudioContext, freq: number, at: number) {
  const start = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(0.5, start + 0.02);
  gain.gain.setValueAtTime(0.5, start + 0.18);
  gain.gain.linearRampToValueAtTime(0, start + 0.2);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + 0.2);
}

export function offRouteAlert(): void {
  navigator.vibrate?.([200, 100, 200]);
  const ctx = audio;
  if (!ctx) return;
  // iOS pauses the audio when the app is left or a call comes in: carry on first, or the tones are never heard.
  void ctx
    .resume()
    .then(() => {
      tone(ctx, 880, 0);
      tone(ctx, 660, 0.3);
    })
    .catch(() => {});
}

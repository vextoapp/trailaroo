# Headline font

`fraunces-headline.woff2` is Fraunces (SIL Open Font License 1.1, see `OFL.txt`; no reserved font name), cut down from
`@fontsource-variable/fraunces` 5.3.0, `files/fraunces-latin-full-normal.woff2` (121 kB) to 50 kB, so the home hero
photo doesn't share the phone's connection with a large font (docs/perf/2026-11-28-m2-baseline.md).

It keeps the optical size axis and weights 500 to 600, and fixes SOFT at 100 and WONK at 0, the only values the
headline styles use. Headlines look the same. To use another weight or SOFT/WONK value, make the file again:

```sh
python3 -m venv .venv && .venv/bin/pip install fonttools brotli
.venv/bin/fonttools varLib.instancer node_modules/@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2 \
  SOFT=100 WONK=0 wght=500:600 -o app/fonts/fraunces-headline.woff2
```

Run from `apps/web`.

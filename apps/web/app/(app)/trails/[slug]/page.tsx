import { DEFAULT_LOCALE, formatClimb, formatDistance, formatDuration, HOME_AREA, maxGradePct, runsOnLines, type Steepness, type SurfaceKind, steepRuns, type Trail, t, trailFacts, windowGrades } from "@trailaroo/core";
import { FORMER_MEMBER } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import placesData from "@trailaroo/core/data/places.json";
import { tourOrder } from "@trailaroo/core/flyover";
import { placeFileSchema } from "@trailaroo/core/places";
import { safetyMessages, tt } from "@trailaroo/core/trail-i18n";
import { describeTrail, nearestTown, routeInWords } from "@trailaroo/core/trail-text";
import { cellOf } from "@trailaroo/core/weather";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DifficultyBadge } from "@/components/difficulty-badge";
import { DownloadButton } from "@/components/downloads/download-button";
import { KeptNote } from "@/components/downloads/kept-note";
import { ElevationProfile } from "@/components/elevation-profile";
import { Icon } from "@/components/icon";
import { IntentLink } from "@/components/intent-link";
import { LazyMap } from "@/components/lazy-map";
import { NewHere } from "@/components/new-here";
import { PhotoCarousel } from "@/components/photo-carousel";
import { PlanLink } from "@/components/plan-link";
import { PreviewBanner } from "@/components/preview-banner";
import { Rating } from "@/components/rating";
import { RememberViewed } from "@/components/remember-viewed";
import { SaveButton } from "@/components/save-button";
import { ShareButton } from "@/components/share-button";
import { Conditions } from "@/components/trail/conditions";
import { HashSheets } from "@/components/trail/hash-sheets";
import { LazySafety } from "@/components/trail/lazy-safety";
import { LazyWeather } from "@/components/trail/lazy-weather";
import { RelatedTrails } from "@/components/trail/related";
import { Reviews } from "@/components/trail/reviews";
import { Sights } from "@/components/trail/sights";
import { StartTrail } from "@/components/trail/start-trail";
import { SurfaceBreakdown } from "@/components/trail/surface-breakdown";
import { Tags } from "@/components/trail/tags";
import { asPhoto, TrailCover } from "@/components/trail-cover";
import { OFFICIAL } from "@/lib/alerts";
import { OG_SIZE, SITE_URL } from "@/lib/site";
import { getConditions, getReviews, getTrail, listTrails } from "@/lib/trails";

/** Screen-reader cue for a link that opens a new tab. */
const NewTab = () => <span className="visually-hidden"> {tt("trail.newTab")}</span>;

type Params = { params: Promise<{ slug: string }> };

const CAPAD_URL = "https://www.dcceew.gov.au/environment/land/nrs/science/capad";
/** Towns for "the nearest town is…", read at build time; server-only, never sent to the browser. */
const places = placeFileSchema.parse(placesData as unknown).places;

// Built for every trail; a trail added later renders on its first visit. Revalidated from the API every 5 minutes.
export const revalidate = 300;
export const generateStaticParams = async () => (await listTrails()).trails.map((trail) => ({ slug: trail.slug }));

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const trail = await getTrail((await params).slug);
  if (!trail) return {};
  const description = metaDescription(trail);
  return {
    title: trail.name,
    description,
    alternates: { canonical: `/trails/${trail.slug}` },
    openGraph: { title: trail.name, description, url: `/trails/${trail.slug}`, images: [{ url: `/trails/${trail.slug}/cover.png`, ...OG_SIZE, alt: t("og.alt") }] },
    twitter: { card: "summary_large_image" },
  };
}

const metaDescription = (trail: Trail) => t("trail.metaDescription", { name: trail.name, length: formatDistance(trail.lengthM), area: HOME_AREA.name });

const STEEPNESS: Steepness[] = ["flat", "moderate", "steep", "very-steep"];
const SURFACES: SurfaceKind[] = ["sealed", "gravel", "dirt", "unknown"];
const labelsFor = <K extends string>(keys: K[], label: (k: K) => string) => Object.fromEntries(keys.map((k) => [k, label(k)])) as Record<K, string>;
/** Labels for the map's colour switch and legend (the map is a client chunk, so it gets them as props). */
const mapColourLabels = {
  group: tt("trail.colourBy"),
  modes: { plain: tt("trail.colour.plain"), steepness: tt("trail.colour.steepness"), surface: tt("trail.colour.surface") },
  steepness: labelsFor(STEEPNESS, (k) => tt(`trail.grade.${k}`)),
  surface: labelsFor(SURFACES, (k) => tt(`trail.surface.${k}`)),
  water: { key: ct("cond.mapKey"), dry: ct("cond.mapDry"), water: ct("cond.mapWater") },
};

/** Labels for the map's 3D flyover and photo tour, passed as props for the same reason. */
const tourLabels = {
  flyover: tt("trail.tour.flyover"), photoTour: tt("trail.tour.photoTour"), play: tt("trail.tour.play"), pause: tt("trail.tour.pause"),
  stop: tt("trail.tour.stop"), progress: tt("trail.tour.progress"), routeInWords: tt("trail.tour.routeInWords"), still: tt("trail.tour.still"),
  playing: tt("trail.tour.playing"), paused: tt("trail.tour.paused"), finished: tt("trail.tour.finished"), photo: tt("trail.tour.photo"),
  previous: tt("trail.tour.previous"), next: tt("trail.tour.next"), close: tt("trail.tour.close"), photoStatus: tt("trail.tour.photoStatus"),
  previousShort: tt("trail.tour.previousShort"), nextShort: tt("trail.tour.nextShort"), closeShort: tt("trail.tour.closeShort"),
};

/** Where each feed's credit links: the agency's home page. */
const CREDIT_HOME = { rfs: "https://www.rfs.nsw.gov.au/", esa: "https://esa.act.gov.au/", npws: "https://www.nationalparks.nsw.gov.au/" } as const;

/** "Safety today": the server writes the heading, a placeholder with the official links and the credits; the panel fills in. */
function Safety({ trail }: { trail: Trail }) {
  const districts = trail.fireDistricts ?? [];
  const nsw = districts.some((d) => d !== "ACT");
  const credits = (["rfs", "esa", "npws"] as const).filter((id) => (id === "esa" ? districts.includes("ACT") : nsw));
  return (
    <>
      <section className="safety" aria-labelledby="safety-h">
        <h2 id="safety-h" className="visually-hidden">{tt("safety.heading")}</h2>
        <LazySafety
          trail={{ name: trail.name, park: trail.park, bbox: trail.bbox, fireDistricts: trail.fireDistricts }}
          messages={safetyMessages()}
          locale={DEFAULT_LOCALE}
          failed={
            <div className="notice" data-severity="warning" role="note">
              <Icon id="i-alert" />
              <div>
                <strong>{tt("safety.error")}</strong> <a href={OFFICIAL.rfs}>{tt("safety.link.rfs")}</a>, <a href={OFFICIAL.esa}>{tt("safety.link.esa")}</a>, <a href={OFFICIAL.npws}>{tt("safety.link.npws")}</a>
              </div>
            </div>
          }
        >
          <p className="meta">
            {tt("safety.checking")} <a href={OFFICIAL.rfs}>{tt("safety.name.rfs")}</a>, <a href={OFFICIAL.esa}>{tt("safety.name.esa")}</a>, <a href={OFFICIAL.npws}>{tt("safety.name.npws")}</a>
          </p>
        </LazySafety>
      </section>
      {credits.length > 0 && (
        <div className="credits safety-credits">
          {credits.map((id) => {
            const [before, after] = tt(`safety.credit.${id}`).split(`{${id}}`);
            return <p key={id} className="meta">{before}<a href={CREDIT_HOME[id]}>{tt(`safety.creditName.${id}`)}</a>{after}</p>;
          })}
        </div>
      )}
    </>
  );
}

const coordFmt = new Intl.NumberFormat(DEFAULT_LOCALE, { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const dateFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "long", year: "numeric" });

export default async function TrailPage({ params }: Params) {
  const trail = await getTrail((await params).slug);
  if (!trail) notFound();
  const [{ importedAt, trails }, reviews, reports] = await Promise.all([listTrails(), getReviews(trail.slug), getConditions(trail.slug)]);
  const waterPoints = (trail.pois ?? []).filter((p) => p.kind === "water").map((p) => ({ osm: p.osm, name: p.name }));
  const [lon, lat] = trail.start;
  const directions = (mode: "driving" | "transit" | "walking") => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=${mode}`;
  const osmUrl = `https://www.openstreetmap.org/relation/${trail.osmId}`;
  const editUrl = `https://www.openstreetmap.org/edit?relation=${trail.osmId}`;
  const routeUrl = `/trails/${trail.slug}/route`;
  const place = trail.park ?? trail.operator ?? trail.network;
  const facts = trailFacts(trail);
  /** Open to the wind: tagged for views, or passing a peak or viewpoint (lowers the wind threshold). */
  const exposed = !!(trail.tags?.some((tag) => tag.tag === "views") || trail.sights?.some((s) => s.kind === "peak" || s.kind === "viewpoint"));
  const length = formatDistance(trail.lengthM);
  const trailPhotos = trail.photos;
  const photos = trailPhotos.map(asPhoto);
  const hasWikidata = trail.sights?.some((s) => s.description);
  const [wikidataBefore, wikidataAfter] = tt("trail.credit.wikidata").split("{wikidata}");
  const [dataCreditBefore, dataCreditAfter] = t("credit.osmLicence").split("{osm}");
  const [capadBefore, capadAfter] = t("credit.capad").split("{capad}");
  const [elevCreditBefore, elevCreditAfter] = t("credit.elevation").split("{mapterhorn}");
  const [mapCreditBefore, mapCreditAfter] = t("credit.map", { osm: "OpenStreetMap" }).split("{protomaps}");
  const url = `${SITE_URL}/trails/${trail.slug}`;
  const profile = trail.stats?.profile;
  const colour = {
    steepness: profile ? runsOnLines(trail.lines, steepRuns(profile, trail.lengthM), trail.lengthM) : [],
    surface: trail.surface ? runsOnLines(trail.lines, trail.surface, trail.lengthM) : [],
  };
  /** The map's photo pins, in the order the route passes them for the photo tour. */
  const tourPhotos = tourOrder(trailPhotos, trail.lines).map((p) => ({ ...asPhoto(p), at: p.at }));
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "TouristAttraction",
    name: trail.name,
    description: metaDescription(trail),
    url,
    image: [`${url}/cover.png`, ...photos.slice(0, 1).map((p) => p.src)],
    geo: { "@type": "GeoCoordinates", latitude: lat, longitude: lon },
    ...(trail.park && { containedInPlace: { "@type": "Park", name: trail.park } }),
  };

  return (
    <main id="main" className="page trail">
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD from our own data, with < escaped
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      <div className="trail-top">
        <IntentLink href="/explore" className="btn btn-quiet"><Icon id="i-back" small />{t("trail.back")}</IntentLink>
        <NewHere />
        <RememberViewed slug={trail.slug} name={trail.name} park={trail.park} />
      </div>
      {photos.length ? <PhotoCarousel photos={photos} label={trail.name} priority /> : <TrailCover trail={trail} className="trail-cover" />}
      <KeptNote slug={trail.slug} />
      <div className="gh-head">
        <h1>{trail.name}</h1>
        <div className="sub">
          {place && <span>{place}</span>}
          {trail.rating.avg !== null && trail.rating.count > 0 && <Rating avg={trail.rating.avg} count={trail.rating.count} />}
          <span className="pill-tag num">{length}</span>
          <span>{t(trail.family === "bike" ? "trail.kindBike" : "trail.kindFoot")}</span>
        </div>
      </div>
      <div className="gh-body">
        <div>
          {facts && trail.stats && (
            <div className="stats trail-stats num">
              <div className="stat"><span className="value">{length}</span><span className="label">{t(trail.stats.routeType === "loop" ? "trail.lengthLoop" : "trail.lengthOneWay")}</span></div>
              <div className="stat"><span className="value">{formatClimb(trail.stats.gainM)}</span><span className="label">{t("trail.climb")}</span></div>
              <div className="stat"><span className="value">{formatDuration(facts.timeS)}</span><span className="label">{t(trail.stats.routeType === "loop" ? "trail.time" : "trail.timeOneWay")}</span></div>
              <div className="stat"><span className="value"><DifficultyBadge level={facts.difficulty} /></span><span className="label">{t("trail.difficulty")}</span></div>
            </div>
          )}
          <div className="actions fact-actions">
            <StartTrail trail={{ slug: trail.slug, name: trail.name, lines: trail.lines, lengthM: trail.lengthM, start: trail.start, stats: trail.stats && { routeType: trail.stats.routeType } }}>
              <Icon id="i-play" />{tt("trail.startThis")}
            </StartTrail>
            <DownloadButton slug={trail.slug} />
            <SaveButton slug={trail.slug} name={trail.name} labelled />
            <ShareButton title={trail.name} url={url} label={tt("trail.share")} />
            <a className="btn" href="#getting-there"><Icon id="i-pin" small />{tt("trail.directionsShort")}</a>
            <PlanLink via="gpx" className="btn" href={`${routeUrl}.gpx`} download><Icon id="i-export" small />{tt("trail.exportGpx")}</PlanLink>
            <PlanLink via="kml" className="btn" href={`${routeUrl}.kml`} download><Icon id="i-export" small />{tt("trail.exportKml")}</PlanLink>
            <a className="btn" href="#suggest-edit"><Icon id="i-edit" small />{tt("trail.suggestEdit")}</a>
            <a className="btn btn-quiet" href="#report-problem"><Icon id="i-flag" small />{tt("trail.reportProblem")}</a>
          </div>
          <HashSheets slug={trail.slug} description={trail.descriptionBy ? (trail.description ?? "") : (trail.description ?? describeTrail(trail, nearestTown(trail.start, places)))} descriptionId={trail.descriptionId} osmEditUrl={editUrl} />
          <Safety trail={trail} />
          <Conditions slug={trail.slug} trailName={trail.name} reports={reports} waterPoints={waterPoints} />
          <div style={{ margin: "var(--space-6) 0" }}><PreviewBanner /></div>
          <section aria-labelledby="route-h" style={{ marginBottom: "var(--space-7)" }}>
            <h2 id="route-h">{t("trail.route")}</h2>
            <div className="mapcard" style={{ marginTop: "var(--space-4)" }}>
              <div className="map trail-map">
                <LazyMap
                  mode="one" slug={trail.slug} label={t("trail.mapLabel", { name: trail.name })} lines={trail.lines} bbox={trail.bbox}
                  start={trail.start} pois={trail.pois ?? []} photos={tourPhotos} colour={colour} labels={mapColourLabels} conditions={reports}
                  lengthM={trail.lengthM} tourLabels={tourLabels}
                />
              </div>
            </div>
            <details id="route-words" className="text-version route-words">
              <summary>{tt("trail.routeInWords")}</summary>
              <ol className="steps">
                {/* biome-ignore lint/suspicious/noArrayIndexKey: a fixed server-rendered list; two lines can read the same */}
                {routeInWords(trail).map((line, i) => <li key={i}>{line}</li>)}
              </ol>
            </details>
            {trail.stats && (
              <div className="mapcard" style={{ marginTop: "var(--space-3)" }}>
                <ElevationProfile
                  profile={trail.stats.profile} lengthM={trail.lengthM} lines={trail.lines}
                  grades={windowGrades(trail.stats.profile, trail.lengthM)} maxGradePct={maxGradePct(trail.stats.profile, trail.lengthM)}
                />
                <ul className="legend band-legend">
                  {STEEPNESS.map((k) => <li key={k}><i style={{ background: `var(--grade-${k})` }} />{mapColourLabels.steepness[k]}</li>)}
                </ul>
              </div>
            )}
            {trail.surface && <SurfaceBreakdown runs={trail.surface} />}
            <p className="meta" style={{ marginTop: "var(--space-3)" }}>{t("trail.estimates")}</p>
          </section>
          <section className="prose" aria-labelledby="trail-about-h" style={{ marginBottom: "var(--space-7)" }}>
            <h2 id="trail-about-h">{tt("trail.aboutTrail")}</h2>
            {trail.descriptionBy ? (
              <>
                {/* A community description replaces the one generated from map data (SPEC > AI features, used carefully). */}
                <p style={{ whiteSpace: "pre-line" }}>{trail.description}</p>
                <p className="byline">
                  {tt("trail.bylineCommunity", { names: trail.descriptionBy.map((n) => (n === FORMER_MEMBER ? tt("trail.formerMember") : n)).join(", ") })} <a href="#suggest-edit">{tt("trail.suggestEdit")}</a> · <a href="#report-description">{tt("trail.reportDescription")}</a>
                </p>
              </>
            ) : (
              <>
                <p>{describeTrail(trail, nearestTown(trail.start, places))}</p>
                {trail.from && trail.to && <p>{t("trail.from", { from: trail.from, to: trail.to })}</p>}
                {trail.description && <p>{trail.description}</p>}
                <p className="byline">{tt("trail.byline")} <a href="#suggest-edit">{tt("trail.writeBetter")}</a> · <a href={editUrl}>{tt("trail.suggestEditOsm")}</a></p>
              </>
            )}
            <h3 id="getting-there">{tt("trail.gettingThere")}</h3>
            <p className="actions">
              <PlanLink via="drive" className="btn" href={directions("driving")} rel="noopener" target="_blank"><Icon id="i-car" small />{tt("trail.drive")}<NewTab /></PlanLink>
              <PlanLink via="transit" className="btn" href={directions("transit")} rel="noopener" target="_blank"><Icon id="i-bus" small />{tt("trail.transit")}<NewTab /></PlanLink>
              <PlanLink via="walk" className="btn" href={directions("walking")} rel="noopener" target="_blank"><Icon id="i-walk" small />{tt("trail.walk")}<NewTab /></PlanLink>
            </p>
            <p className="meta">{tt("trail.directionsNote")}</p>
          </section>
          {trail.sights && <Sights sights={trail.sights} />}
          <Tags tags={trail.tags ?? []} lengthM={trail.lengthM} />
          <section className="section" aria-labelledby="wx-h">
            <h2 id="wx-h" tabIndex={-1}>{tt("weather.heading")}</h2>
            <LazyWeather
              cell={cellOf(trail.start)} exposed={exposed} timeS={facts?.timeS} routeType={trail.stats?.routeType}
              words={{ error: tt("weather.error"), loading: tt("weather.loading"), retry: tt("weather.retry") }}
            />
            <noscript><p className="meta">{tt("weather.noscript")}</p></noscript>
          </section>
          <Reviews slug={trail.slug} trailName={trail.name} list={reviews} />
          <RelatedTrails trail={trail} trails={trails} />
          <section aria-labelledby="about-h" style={{ marginTop: "var(--space-7)" }}>
            <h2 id="about-h">{t("trail.aboutData")}</h2>
            <p style={{ marginTop: "var(--space-3)" }}>{t("trail.aboutDataBody", { id: trail.osmId, date: dateFmt.format(new Date(importedAt)) })}</p>
            <p style={{ marginTop: "var(--space-2)" }}><a href={osmUrl}>{t("trail.viewOsm")}</a></p>
            <p className="meta" style={{ marginTop: "var(--space-2)" }}>
              {dataCreditBefore}<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>{dataCreditAfter}{" "}
              {mapCreditBefore}<a href="https://protomaps.com">Protomaps</a>{mapCreditAfter}{" "}
              {elevCreditBefore}<a href="https://mapterhorn.com/attribution">Mapterhorn</a>{elevCreditAfter}
              {trail.park && <> {capadBefore}<a href={CAPAD_URL}>CAPAD 2024</a>{capadAfter}</>}
              {hasWikidata && <> {wikidataBefore}<a href="https://www.wikidata.org">Wikidata</a>{wikidataAfter}</>}
            </p>
          </section>
        </div>
        <aside className="book" aria-label={t("trail.actions")}>
          <div className="book-detail">
            <p className="num" style={{ fontWeight: 650, fontSize: "var(--step-1)" }}>{facts ? `${length} · ${formatDuration(facts.timeS)}` : length}</p>
            <p className="meta num">{t("trail.start")}: {coordFmt.format(lat)}, {coordFmt.format(lon)}</p>
          </div>
          <b className="book-phone num">{length}</b>
          <PlanLink via="drive" className="btn btn-primary" href={directions("driving")} rel="noopener" target="_blank"><Icon id="i-car" small />{t("trail.directions")}<NewTab /></PlanLink>
        </aside>
      </div>
    </main>
  );
}

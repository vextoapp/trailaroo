CREATE EXTENSION IF NOT EXISTS postgis;
--> statement-breakpoint
CREATE TABLE "trail_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trail_id" uuid NOT NULL,
	"previous" jsonb NOT NULL,
	"reason" text NOT NULL,
	"editor_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trails" (
	"id" uuid PRIMARY KEY NOT NULL,
	"osm_id" bigint NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"data" jsonb NOT NULL,
	"photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"geom" geometry(MultiLineString, 4326) NOT NULL,
	"start" geometry(Point, 4326) NOT NULL,
	"imported_at" date NOT NULL,
	"rating_avg" real,
	"rating_count" integer DEFAULT 0 NOT NULL,
	"community_tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trails_osm_id_unique" UNIQUE("osm_id"),
	CONSTRAINT "trails_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "trail_versions" ADD CONSTRAINT "trail_versions_trail_id_trails_id_fk" FOREIGN KEY ("trail_id") REFERENCES "public"."trails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trails_geom_idx" ON "trails" USING gist ("geom");--> statement-breakpoint
CREATE INDEX "trails_start_idx" ON "trails" USING gist ("start");
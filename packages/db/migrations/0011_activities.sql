CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"trail_id" uuid,
	"activity" text NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"duration_s" integer,
	"moving_s" integer,
	"distance_m" integer,
	"estimated_m" integer,
	"gain_m" integer,
	"loss_m" integer,
	"climb_source" text,
	"geom" geometry(MultiLineStringZ, 4326),
	"pauses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"auto_pauses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"waypoints" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"name" text,
	"note" text,
	"source" text DEFAULT 'web' NOT NULL,
	"last_point_at" timestamp with time zone,
	"last_position" geometry(Point, 4326),
	"contributes" boolean DEFAULT true NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"license" text DEFAULT 'CC-BY-SA-4.0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "activity_points" (
	"activity_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"t" timestamp with time zone NOT NULL,
	"lon" double precision NOT NULL,
	"lat" double precision NOT NULL,
	"ele" real,
	"accuracy" real NOT NULL,
	"speed" real,
	CONSTRAINT "activity_points_activity_id_seq_pk" PRIMARY KEY("activity_id","seq")
);
--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_trail_id_trails_id_fk" FOREIGN KEY ("trail_id") REFERENCES "public"."trails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_points" ADD CONSTRAINT "activity_points_activity_id_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activities_user_started_idx" ON "activities" USING btree ("user_id","started_at" DESC NULLS LAST);
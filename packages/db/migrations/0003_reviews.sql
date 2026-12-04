CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trail_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"rating" integer NOT NULL,
	"body" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"parking" text,
	"difficulty_felt" text,
	"hiked_on" date NOT NULL,
	"activity" text,
	"photo_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"moderation_state" text DEFAULT 'pending' NOT NULL,
	"moderation_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"license" text DEFAULT 'CC-BY-SA-4.0' NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(body, ''))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "reviews_rating_range" CHECK ("reviews"."rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_trail_id_trails_id_fk" FOREIGN KEY ("trail_id") REFERENCES "public"."trails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_one_per_hike" ON "reviews" USING btree ("trail_id","user_id","hiked_on") WHERE "reviews"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "reviews_trail_state_idx" ON "reviews" USING btree ("trail_id","moderation_state","created_at");--> statement-breakpoint
CREATE INDEX "reviews_search_idx" ON "reviews" USING gin ("search");
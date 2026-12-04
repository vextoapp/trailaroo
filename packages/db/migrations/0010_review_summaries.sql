CREATE TABLE "review_summaries" (
	"trail_id" uuid PRIMARY KEY NOT NULL,
	"sentences" jsonb NOT NULL,
	"review_count" integer NOT NULL,
	"newest_review_at" timestamp with time zone NOT NULL,
	"model" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "review_summaries" ADD CONSTRAINT "review_summaries_trail_id_trails_id_fk" FOREIGN KEY ("trail_id") REFERENCES "public"."trails"("id") ON DELETE no action ON UPDATE no action;
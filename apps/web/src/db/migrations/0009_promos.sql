ALTER TABLE `bets` ADD `pair` text;
--> statement-breakpoint
ALTER TABLE `bets` ADD `starts_at` text;
--> statement-breakpoint
CREATE TABLE `promos` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`offer` text DEFAULT '' NOT NULL,
	`offer_kind` text DEFAULT 'bet_and_get' NOT NULL,
	`stage` text NOT NULL,
	`deposited_cents` integer DEFAULT 0 NOT NULL,
	`withdrawn_cents` integer DEFAULT 0 NOT NULL,
	`bonus_count` integer DEFAULT 0 NOT NULL,
	`bonus_cents` integer DEFAULT 0 NOT NULL,
	`next_expiry` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`rev` integer
);

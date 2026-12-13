CREATE TABLE `bets` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`date` text NOT NULL,
	`sport` text DEFAULT '' NOT NULL,
	`event` text DEFAULT '' NOT NULL,
	`pick` text NOT NULL,
	`market` text DEFAULT '' NOT NULL,
	`book` text DEFAULT '' NOT NULL,
	`odds` integer NOT NULL,
	`stake_cents` integer NOT NULL,
	`status` text NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`rev` integer
);
--> statement-breakpoint
CREATE TABLE `prices` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`price_cents` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`rev` integer
);
--> statement-breakpoint
CREATE TABLE `trades` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`symbol` text NOT NULL,
	`side` text NOT NULL,
	`qty_e8` integer NOT NULL,
	`price_cents` integer NOT NULL,
	`fee_cents` integer DEFAULT 0 NOT NULL,
	`account` text DEFAULT '' NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`rev` integer
);

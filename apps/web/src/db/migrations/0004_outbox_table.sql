-- Client-only, hand-written. Which synced table an outbox entry belongs to;
-- entries from before this migration are all tasks. See docs/SYNC.md.
ALTER TABLE `_outbox` ADD `table_name` text DEFAULT 'tasks' NOT NULL;

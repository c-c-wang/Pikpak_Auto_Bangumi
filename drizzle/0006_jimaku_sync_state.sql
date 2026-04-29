CREATE TABLE `jimaku_subject_sync_state` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer NOT NULL,
	`subject_title` text NOT NULL,
	`season_number` integer NOT NULL,
	`sync_mode` text NOT NULL,
	`run_status` text NOT NULL,
	`entry_id` integer,
	`entry_title` text,
	`selected_subtitle_name` text,
	`output_path` text,
	`requires_manual_confirmation` integer DEFAULT false NOT NULL,
	`error_message` text,
	`last_synced_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
CREATE UNIQUE INDEX `jimaku_subject_sync_state_subject_id_unique` ON `jimaku_subject_sync_state` (`subject_id`);
CREATE TABLE `jimaku_subtitle_candidates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_id` integer NOT NULL,
	`subject_title` text NOT NULL,
	`season_number` integer NOT NULL,
	`entry_id` integer,
	`entry_title` text,
	`candidate_key` text NOT NULL,
	`source_entry_id` integer,
	`subtitle_name` text NOT NULL,
	`download_url` text NOT NULL,
	`source_size_bytes` integer,
	`uploaded_at` text,
	`match_status` text NOT NULL DEFAULT 'pending',
	`match_confidence_basis_points` integer NOT NULL DEFAULT 0,
	`matched_episode_number` integer,
	`match_reason` text,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);

CREATE UNIQUE INDEX `jimaku_subtitle_candidates_candidate_key_unique` ON `jimaku_subtitle_candidates` (`candidate_key`);
CREATE INDEX `jimaku_subtitle_candidates_subject_id_idx` ON `jimaku_subtitle_candidates` (`subject_id`);
CREATE INDEX `jimaku_subtitle_candidates_match_status_idx` ON `jimaku_subtitle_candidates` (`match_status`);

CREATE TABLE `jimaku_subtitle_decision_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`candidate_id` integer NOT NULL,
	`decision_state` text NOT NULL DEFAULT 'pending',
	`language_tag` text NOT NULL DEFAULT 'unknown',
	`language_evidence_json` text NOT NULL DEFAULT '[]',
	`delete_reason` text,
	`decided_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `jimaku_subtitle_candidates`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `jimaku_subtitle_decision_records_candidate_id_idx` ON `jimaku_subtitle_decision_records` (`candidate_id`);
CREATE INDEX `jimaku_subtitle_decision_records_state_idx` ON `jimaku_subtitle_decision_records` (`decision_state`);

CREATE TABLE `jimaku_subtitle_lifecycle_state` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`candidate_id` integer NOT NULL,
	`current_status` text NOT NULL DEFAULT 'discovered',
	`local_file_path` text,
	`local_file_size_bytes` integer,
	`final_file_name` text,
	`final_file_path` text,
	`last_action_name` text NOT NULL DEFAULT 'discover',
	`last_action_reason` text,
	`downloaded_at` text,
	`language_checked_at` text,
	`deleted_at` text,
	`renamed_at` text,
	`last_action_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `jimaku_subtitle_candidates`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `jimaku_subtitle_lifecycle_state_candidate_id_unique` ON `jimaku_subtitle_lifecycle_state` (`candidate_id`);
CREATE INDEX `jimaku_subtitle_lifecycle_state_status_idx` ON `jimaku_subtitle_lifecycle_state` (`current_status`);
CREATE INDEX `jimaku_subtitle_lifecycle_state_last_action_at_idx` ON `jimaku_subtitle_lifecycle_state` (`last_action_at`);
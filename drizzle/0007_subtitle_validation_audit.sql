CREATE TABLE `subtitle_probe_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer,
	`source_tool` text NOT NULL,
	`file_path` text NOT NULL,
	`success` integer DEFAULT false NOT NULL,
	`evidence_json` text NOT NULL,
	`raw_output` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `pikpak_tasks`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE `subtitle_decision_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`probe_result_id` integer NOT NULL,
	`decision_state` text NOT NULL,
	`confidence_basis_points` integer DEFAULT 0 NOT NULL,
	`reasons_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`probe_result_id`) REFERENCES `subtitle_probe_results`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `subtitle_remediation_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`decision_record_id` integer NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`decision_record_id`) REFERENCES `subtitle_decision_records`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `subtitle_remediation_action_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`attempt_id` integer NOT NULL,
	`action_name` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`attempt_id`) REFERENCES `subtitle_remediation_attempts`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `subtitle_probe_results_task_id_idx` ON `subtitle_probe_results` (`task_id`);
CREATE INDEX `subtitle_decision_records_probe_result_id_idx` ON `subtitle_decision_records` (`probe_result_id`);
CREATE INDEX `subtitle_remediation_attempts_decision_record_id_idx` ON `subtitle_remediation_attempts` (`decision_record_id`);
CREATE INDEX `subtitle_remediation_action_logs_attempt_id_idx` ON `subtitle_remediation_action_logs` (`attempt_id`);

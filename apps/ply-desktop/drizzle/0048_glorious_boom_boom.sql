CREATE TABLE `workbench_projects` (
	`requirement_id` text NOT NULL,
	`project_id` text NOT NULL,
	`repository_id` text,
	`baseline_commit` text,
	`integration_branch` text,
	`target_branch` text,
	`modules` text,
	PRIMARY KEY(`requirement_id`, `project_id`),
	FOREIGN KEY (`requirement_id`) REFERENCES `workbench_requirements`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_workbench_projects_project_id` ON `workbench_projects` (`project_id`);--> statement-breakpoint
CREATE TABLE `workbench_requirements` (
	`id` text PRIMARY KEY NOT NULL,
	`legacy_requirement_id` text,
	`title` text,
	`goal` text,
	`template_id` text,
	`template_version` integer,
	`strategy` text,
	`state` text,
	`revision` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`legacy_requirement_id`) REFERENCES `requirements`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`template_id`,`template_version`) REFERENCES `workbench_templates`(`id`,`version`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workbench_requirements_legacy_requirement_id_unique` ON `workbench_requirements` (`legacy_requirement_id`);--> statement-breakpoint
CREATE TABLE `workbench_templates` (
	`id` text NOT NULL,
	`version` integer NOT NULL,
	`title` text NOT NULL,
	`definition` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`id`, `version`)
);

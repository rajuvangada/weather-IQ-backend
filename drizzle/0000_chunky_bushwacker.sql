CREATE TABLE `user_preferences` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`email_notifications` boolean NOT NULL DEFAULT true,
	`push_notifications` boolean NOT NULL DEFAULT true,
	`sms_notifications` boolean NOT NULL DEFAULT false,
	`quiet_hours_enabled` boolean NOT NULL DEFAULT false,
	`quiet_hours_start` varchar(5),
	`quiet_hours_end` varchar(5),
	`temperature_unit` enum('celsius','fahrenheit') NOT NULL DEFAULT 'celsius',
	`sound_enabled` boolean NOT NULL DEFAULT true,
	`notification_channels` text,
	`alert_sound` varchar(50) DEFAULT 'default',
	`language` varchar(10) DEFAULT 'en',
	`webhook_url` varchar(500),
	CONSTRAINT `user_preferences_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` int AUTO_INCREMENT NOT NULL,
	`email` varchar(255) NOT NULL,
	`password` varchar(255) NOT NULL,
	`name` varchar(100) NOT NULL,
	`role` enum('user','manager','admin') NOT NULL DEFAULT 'user',
	`phone_number` varchar(20),
	`fcm_token` text,
	`timezone` varchar(50) DEFAULT 'UTC',
	`language` varchar(10) DEFAULT 'en',
	`notification_enabled` boolean NOT NULL DEFAULT true,
	`unsubscribe_token` varchar(100),
	`is_active` boolean NOT NULL DEFAULT true,
	`last_login_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_unique` UNIQUE(`email`),
	CONSTRAINT `users_unsubscribe_token_unique` UNIQUE(`unsubscribe_token`)
);
--> statement-breakpoint
CREATE TABLE `locations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`location_name` varchar(255) NOT NULL,
	`nickname` varchar(100),
	`city` varchar(100) NOT NULL,
	`state` varchar(100),
	`country` varchar(100) NOT NULL,
	`zip_code` varchar(20),
	`latitude` decimal(10,7) NOT NULL,
	`longitude` decimal(10,7) NOT NULL,
	`timezone` varchar(50),
	`is_primary` boolean NOT NULL DEFAULT false,
	`is_active` boolean NOT NULL DEFAULT true,
	`is_deleted` boolean NOT NULL DEFAULT false,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `locations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `weather_data` (
	`id` int AUTO_INCREMENT NOT NULL,
	`location_id` int NOT NULL,
	`temperature` decimal(5,2) NOT NULL,
	`feels_like` decimal(5,2) NOT NULL,
	`humidity` int NOT NULL,
	`pressure` int NOT NULL,
	`wind_speed` decimal(5,2) NOT NULL,
	`wind_direction` int NOT NULL,
	`visibility` int NOT NULL,
	`cloud_cover` int NOT NULL,
	`precipitation` decimal(6,2) DEFAULT '0',
	`precipitation_prob` int DEFAULT 0,
	`uv_index` decimal(3,1),
	`aqi` int,
	`weather_condition` varchar(50) NOT NULL,
	`weather_description` varchar(100) NOT NULL,
	`weather_icon` varchar(10) NOT NULL,
	`icon_code` varchar(10),
	`sunrise` timestamp NOT NULL,
	`sunset` timestamp NOT NULL,
	`fetched_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `weather_data_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `weather_forecast` (
	`id` int AUTO_INCREMENT NOT NULL,
	`location_id` int NOT NULL,
	`forecast_type` enum('hourly','daily') NOT NULL,
	`forecast_date` timestamp NOT NULL,
	`temperature` decimal(5,2) NOT NULL,
	`temperature_high` decimal(5,2),
	`temperature_low` decimal(5,2),
	`humidity` int NOT NULL,
	`precipitation_prob` int NOT NULL DEFAULT 0,
	`precipitation_amount` decimal(6,2) DEFAULT '0',
	`wind_speed` decimal(5,2) NOT NULL,
	`weather_condition` varchar(50) NOT NULL,
	`weather_icon` varchar(10) NOT NULL,
	`confidence_score` decimal(5,4),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `weather_forecast_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `weather_predictions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`location_id` int NOT NULL,
	`prediction_type` varchar(50) NOT NULL,
	`prediction_date` timestamp NOT NULL,
	`predicted_value` decimal(10,4) NOT NULL,
	`confidence` decimal(5,4) NOT NULL,
	`model_version` varchar(20) NOT NULL,
	`actual_value` decimal(10,4),
	`accuracy` decimal(5,2),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `weather_predictions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `alert_rules` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`location_id` int,
	`rule_name` varchar(100) NOT NULL,
	`rule_description` text,
	`condition_type` varchar(50) NOT NULL,
	`parameter` varchar(50) NOT NULL,
	`operator` varchar(10) NOT NULL,
	`threshold_value` decimal(10,2) NOT NULL,
	`logic_operator` varchar(10) DEFAULT 'AND',
	`priority` enum('critical','high','medium','low','info') NOT NULL DEFAULT 'medium',
	`is_active` boolean NOT NULL DEFAULT true,
	`cooldown_minutes` int NOT NULL DEFAULT 60,
	`last_triggered_at` timestamp,
	`notify_channels` varchar(255) NOT NULL DEFAULT 'in_app',
	`time_restrictions` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `alert_rules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `alerts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`rule_id` int,
	`user_id` int NOT NULL,
	`location_id` int,
	`alert_type` varchar(50) DEFAULT 'rule_based',
	`alert_title` varchar(255) NOT NULL,
	`message` text NOT NULL,
	`severity` enum('critical','high','medium','low','info') NOT NULL DEFAULT 'medium',
	`weather_data` text,
	`is_read` boolean NOT NULL DEFAULT false,
	`acknowledged_at` timestamp,
	`expires_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `alerts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` int AUTO_INCREMENT NOT NULL,
	`alert_id` int,
	`user_id` int NOT NULL,
	`channel` enum('email','sms','push','in_app','webhook') NOT NULL,
	`recipient` varchar(255),
	`status` enum('pending','sent','delivered','failed') NOT NULL DEFAULT 'pending',
	`sent_at` timestamp,
	`delivered_at` timestamp,
	`error_message` text,
	`retry_count` int NOT NULL DEFAULT 0,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `notifications_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `group_members` (
	`id` int AUTO_INCREMENT NOT NULL,
	`group_id` int NOT NULL,
	`user_id` int NOT NULL,
	`role` enum('owner','admin','member') NOT NULL DEFAULT 'member',
	`joined_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `group_members_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `groups` (
	`id` int AUTO_INCREMENT NOT NULL,
	`owner_id` int NOT NULL,
	`group_name` varchar(100) NOT NULL,
	`description` text,
	`is_deleted` boolean NOT NULL DEFAULT false,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `groups_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `activities` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`activity_name` varchar(100) NOT NULL,
	`activity_type` varchar(100),
	`description` text,
	`location_id` int,
	`scheduled_date` date,
	`scheduled_time` varchar(10),
	`weather_requirements` text,
	`status` enum('planned','confirmed','cancelled','completed','scheduled','rescheduled') DEFAULT 'planned',
	`min_temp` int,
	`max_temp` int,
	`max_wind_speed` int,
	`max_precip_prob` int,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `activities_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `api_usage` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int,
	`api_provider` varchar(50),
	`endpoint` varchar(255),
	`method` varchar(10),
	`status_code` int,
	`request_count` int DEFAULT 1,
	`response_time` int,
	`date` date NOT NULL DEFAULT (CURRENT_DATE),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `api_usage_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `activity_logs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`action` varchar(100) NOT NULL,
	`resource_type` varchar(50),
	`resource_id` int,
	`details` text,
	`ip_address` varchar(45),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `activity_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `user_preferences` ADD CONSTRAINT `user_preferences_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `locations` ADD CONSTRAINT `locations_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `weather_data` ADD CONSTRAINT `weather_data_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `weather_forecast` ADD CONSTRAINT `weather_forecast_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `weather_predictions` ADD CONSTRAINT `weather_predictions_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `alert_rules` ADD CONSTRAINT `alert_rules_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `alert_rules` ADD CONSTRAINT `alert_rules_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `alerts` ADD CONSTRAINT `alerts_rule_id_alert_rules_id_fk` FOREIGN KEY (`rule_id`) REFERENCES `alert_rules`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `alerts` ADD CONSTRAINT `alerts_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `alerts` ADD CONSTRAINT `alerts_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_alert_id_alerts_id_fk` FOREIGN KEY (`alert_id`) REFERENCES `alerts`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `group_members` ADD CONSTRAINT `group_members_group_id_groups_id_fk` FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `group_members` ADD CONSTRAINT `group_members_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `groups` ADD CONSTRAINT `groups_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activities` ADD CONSTRAINT `activities_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activities` ADD CONSTRAINT `activities_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `api_usage` ADD CONSTRAINT `api_usage_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `activity_logs` ADD CONSTRAINT `activity_logs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;
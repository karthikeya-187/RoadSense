export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      content_privacy_reports: {
        Row: {
          created_at: string;
          details: string;
          id: string;
          report_category: string;
          reporter_contact_email: string | null;
          reporter_user_id: string | null;
          resolution_summary: string | null;
          reviewed_at: string | null;
          reviewed_by_context: string | null;
          status: string;
          target_hazard_id: string | null;
          target_type: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          details: string;
          id?: string;
          report_category: string;
          reporter_contact_email?: string | null;
          reporter_user_id?: string | null;
          resolution_summary?: string | null;
          reviewed_at?: string | null;
          reviewed_by_context?: string | null;
          status?: string;
          target_hazard_id?: string | null;
          target_type: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          details?: string;
          id?: string;
          report_category?: string;
          reporter_contact_email?: string | null;
          reporter_user_id?: string | null;
          resolution_summary?: string | null;
          reviewed_at?: string | null;
          reviewed_by_context?: string | null;
          status?: string;
          target_hazard_id?: string | null;
          target_type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "content_privacy_reports_target_hazard_id_fkey";
            columns: ["target_hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "content_privacy_reports_target_hazard_id_fkey";
            columns: ["target_hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
        ];
      };
      hazard_categories: {
        Row: {
          code: string;
          created_at: string;
          description_en: string;
          display_order: number;
          id: string;
          is_active: boolean;
          name_en: string;
          name_te: string;
          requires_baseline_evidence: boolean;
          requires_manual_verification: boolean;
          translation_key: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          created_at?: string;
          description_en: string;
          display_order?: number;
          id?: string;
          is_active?: boolean;
          name_en: string;
          name_te: string;
          requires_baseline_evidence?: boolean;
          requires_manual_verification?: boolean;
          translation_key: string;
          updated_at?: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          description_en?: string;
          display_order?: number;
          id?: string;
          is_active?: boolean;
          name_en?: string;
          name_te?: string;
          requires_baseline_evidence?: boolean;
          requires_manual_verification?: boolean;
          translation_key?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      hazard_confirmations: {
        Row: {
          confirmation_epoch: number;
          confirmation_type: Database["public"]["Enums"]["hazard_confirmation_type"];
          confirming_user_id: string | null;
          created_at: string;
          hazard_id: string;
          id: string;
          is_counted_independent: boolean;
          note: string | null;
          observed_at: string;
          supporting_image_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          confirmation_epoch?: number;
          confirmation_type: Database["public"]["Enums"]["hazard_confirmation_type"];
          confirming_user_id?: string | null;
          created_at?: string;
          hazard_id: string;
          id?: string;
          is_counted_independent?: boolean;
          note?: string | null;
          observed_at: string;
          supporting_image_id?: string | null;
          updated_at?: string;
        };
        Update: {
          confirmation_epoch?: number;
          confirmation_type?: Database["public"]["Enums"]["hazard_confirmation_type"];
          confirming_user_id?: string | null;
          created_at?: string;
          hazard_id?: string;
          id?: string;
          is_counted_independent?: boolean;
          note?: string | null;
          observed_at?: string;
          supporting_image_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "hazard_confirmations_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_confirmations_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_confirmations_supporting_image_id_fkey";
            columns: ["supporting_image_id"];
            isOneToOne: false;
            referencedRelation: "report_images";
            referencedColumns: ["id"];
          },
        ];
      };
      hazard_events: {
        Row: {
          actor_role_snapshot: string;
          actor_user_id: string | null;
          created_at: string;
          event_type: Database["public"]["Enums"]["hazard_event_type"];
          hazard_id: string;
          id: string;
          lifecycle_episode: number;
          new_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          occurred_at: string;
          previous_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          related_repair_claim_id: string | null;
          related_report_id: string | null;
          summary_code: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_role_snapshot: string;
          actor_user_id?: string | null;
          created_at?: string;
          event_type: Database["public"]["Enums"]["hazard_event_type"];
          hazard_id: string;
          id?: string;
          lifecycle_episode?: number;
          new_lifecycle_status?: Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          occurred_at?: string;
          previous_lifecycle_status?: Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          related_repair_claim_id?: string | null;
          related_report_id?: string | null;
          summary_code?: string | null;
        };
        Update: {
          actor_role_snapshot?: string;
          actor_user_id?: string | null;
          created_at?: string;
          event_type?: Database["public"]["Enums"]["hazard_event_type"];
          hazard_id?: string;
          id?: string;
          lifecycle_episode?: number;
          new_lifecycle_status?: Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          occurred_at?: string;
          previous_lifecycle_status?: Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          related_repair_claim_id?: string | null;
          related_report_id?: string | null;
          summary_code?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "hazard_events_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_events_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_events_related_repair_claim_id_fkey";
            columns: ["related_repair_claim_id"];
            isOneToOne: false;
            referencedRelation: "repair_claims";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_events_related_report_id_fkey";
            columns: ["related_report_id"];
            isOneToOne: false;
            referencedRelation: "hazard_reports";
            referencedColumns: ["id"];
          },
        ];
      };
      hazard_reopening_requests: {
        Row: {
          created_at: string;
          decided_at: string | null;
          decided_by: string | null;
          decision_reason: string | null;
          evidence_report_id: string | null;
          hazard_id: string;
          id: string;
          lifecycle_episode: number;
          reason_code: string;
          request_notes: string | null;
          requester_id: string | null;
          review_state: string;
          supporting_image_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_reason?: string | null;
          evidence_report_id?: string | null;
          hazard_id: string;
          id?: string;
          lifecycle_episode?: number;
          reason_code: string;
          request_notes?: string | null;
          requester_id?: string | null;
          review_state?: string;
          supporting_image_id?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_reason?: string | null;
          evidence_report_id?: string | null;
          hazard_id?: string;
          id?: string;
          lifecycle_episode?: number;
          reason_code?: string;
          request_notes?: string | null;
          requester_id?: string | null;
          review_state?: string;
          supporting_image_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "hazard_reopening_requests_evidence_report_id_fkey";
            columns: ["evidence_report_id"];
            isOneToOne: false;
            referencedRelation: "hazard_reports";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_reopening_requests_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_reopening_requests_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_reopening_requests_supporting_image_id_fkey";
            columns: ["supporting_image_id"];
            isOneToOne: false;
            referencedRelation: "report_images";
            referencedColumns: ["id"];
          },
        ];
      };
      hazard_reports: {
        Row: {
          anonymous_ip_hash: string | null;
          anonymous_ip_hash_purged_at: string | null;
          anonymous_reference_code: string | null;
          category_id: string;
          citizen_moderation_note: string | null;
          client_captured_at: string | null;
          client_idempotency_key: string;
          created_at: string;
          description: string | null;
          evidence_assessed_at: string | null;
          evidence_assessment_reasons: string[];
          evidence_assessment_status: string;
          evidence_processing_status: Database["public"]["Enums"]["evidence_processing_status"];
          expires_at: string | null;
          gps_accuracy_meters: number | null;
          hazard_id: string | null;
          id: string;
          info_requested_at: string | null;
          is_anonymous: boolean;
          landmark_note: string | null;
          location_source: string;
          matching_algorithm_version: string | null;
          matching_evaluated_at: string | null;
          matching_status: string;
          moderation_decided_at: string | null;
          moderation_decided_by: string | null;
          moderation_state: Database["public"]["Enums"]["moderation_publication_status"];
          needs_additional_info: boolean;
          pilot_area_id: string | null;
          privacy_acknowledged_at: string | null;
          reported_latitude: number;
          reported_location: unknown;
          reported_longitude: number;
          reporter_id: string | null;
          server_received_at: string;
          submission_state: string;
          submitted_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          anonymous_ip_hash?: string | null;
          anonymous_ip_hash_purged_at?: string | null;
          anonymous_reference_code?: string | null;
          category_id: string;
          citizen_moderation_note?: string | null;
          client_captured_at?: string | null;
          client_idempotency_key: string;
          created_at?: string;
          description?: string | null;
          evidence_assessed_at?: string | null;
          evidence_assessment_reasons?: string[];
          evidence_assessment_status?: string;
          evidence_processing_status?: Database["public"]["Enums"]["evidence_processing_status"];
          expires_at?: string | null;
          gps_accuracy_meters?: number | null;
          hazard_id?: string | null;
          id?: string;
          info_requested_at?: string | null;
          is_anonymous?: boolean;
          landmark_note?: string | null;
          location_source?: string;
          matching_algorithm_version?: string | null;
          matching_evaluated_at?: string | null;
          matching_status?: string;
          moderation_decided_at?: string | null;
          moderation_decided_by?: string | null;
          moderation_state?: Database["public"]["Enums"]["moderation_publication_status"];
          needs_additional_info?: boolean;
          pilot_area_id?: string | null;
          privacy_acknowledged_at?: string | null;
          reported_latitude: number;
          reported_location: unknown;
          reported_longitude: number;
          reporter_id?: string | null;
          server_received_at?: string;
          submission_state?: string;
          submitted_at?: string | null;
          updated_at?: string;
        };
        Update: {
          category_id?: string;
          citizen_moderation_note?: string | null;
          client_captured_at?: string | null;
          client_idempotency_key?: string;
          created_at?: string;
          description?: string | null;
          evidence_assessed_at?: string | null;
          evidence_assessment_reasons?: string[];
          evidence_assessment_status?: string;
          evidence_processing_status?: Database["public"]["Enums"]["evidence_processing_status"];
          expires_at?: string | null;
          gps_accuracy_meters?: number | null;
          hazard_id?: string | null;
          id?: string;
          info_requested_at?: string | null;
          landmark_note?: string | null;
          location_source?: string;
          matching_algorithm_version?: string | null;
          matching_evaluated_at?: string | null;
          matching_status?: string;
          moderation_decided_at?: string | null;
          moderation_decided_by?: string | null;
          moderation_state?: Database["public"]["Enums"]["moderation_publication_status"];
          needs_additional_info?: boolean;
          pilot_area_id?: string | null;
          reported_latitude?: number;
          reported_location?: unknown;
          reported_longitude?: number;
          reporter_id?: string | null;
          server_received_at?: string;
          submission_state?: string;
          submitted_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "hazard_reports_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "hazard_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_reports_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_reports_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazard_reports_pilot_area_id_fkey";
            columns: ["pilot_area_id"];
            isOneToOne: false;
            referencedRelation: "pilot_areas";
            referencedColumns: ["id"];
          },
        ];
      };
      hazards: {
        Row: {
          canonical_hazard_id: string | null;
          category_id: string;
          confidence_status: string;
          created_at: string;
          current_confirmation_epoch: number;
          current_lifecycle_episode: number;
          estimated_severity: number | null;
          evidence_confidence: number | null;
          first_observed_at: string;
          id: string;
          independent_confirmation_count: number;
          last_observed_at: string;
          last_reopened_at: string | null;
          latitude: number;
          lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location: unknown;
          location_accuracy_meters: number | null;
          longitude: number;
          moderation_status: Database["public"]["Enums"]["moderation_publication_status"];
          pilot_area_id: string | null;
          reopen_count: number;
          report_count: number;
          resolved_at: string | null;
          severity_uncertainty: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          canonical_hazard_id?: string | null;
          category_id: string;
          confidence_status?: string;
          created_at?: string;
          current_confirmation_epoch?: number;
          current_lifecycle_episode?: number;
          estimated_severity?: number | null;
          evidence_confidence?: number | null;
          first_observed_at: string;
          id?: string;
          independent_confirmation_count?: number;
          last_observed_at: string;
          last_reopened_at?: string | null;
          latitude: number;
          lifecycle_status?: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location: unknown;
          location_accuracy_meters?: number | null;
          longitude: number;
          moderation_status?: Database["public"]["Enums"]["moderation_publication_status"];
          pilot_area_id?: string | null;
          reopen_count?: number;
          report_count?: number;
          resolved_at?: string | null;
          severity_uncertainty?: string;
          updated_at?: string;
        };
        Update: {
          canonical_hazard_id?: string | null;
          category_id?: string;
          confidence_status?: string;
          created_at?: string;
          current_confirmation_epoch?: number;
          current_lifecycle_episode?: number;
          estimated_severity?: number | null;
          evidence_confidence?: number | null;
          first_observed_at?: string;
          id?: string;
          independent_confirmation_count?: number;
          last_observed_at?: string;
          last_reopened_at?: string | null;
          latitude?: number;
          lifecycle_status?: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location?: unknown;
          location_accuracy_meters?: number | null;
          longitude?: number;
          moderation_status?: Database["public"]["Enums"]["moderation_publication_status"];
          pilot_area_id?: string | null;
          reopen_count?: number;
          report_count?: number;
          resolved_at?: string | null;
          severity_uncertainty?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "hazards_canonical_hazard_id_fkey";
            columns: ["canonical_hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazards_canonical_hazard_id_fkey";
            columns: ["canonical_hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazards_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "hazard_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazards_pilot_area_id_fkey";
            columns: ["pilot_area_id"];
            isOneToOne: false;
            referencedRelation: "pilot_areas";
            referencedColumns: ["id"];
          },
        ];
      };
      moderation_actions: {
        Row: {
          action_type: string;
          actor_context: string;
          actor_role: Database["public"]["Enums"]["app_role"] | null;
          actor_user_id: string | null;
          created_at: string;
          id: string;
          previous_state: string | null;
          reason: string;
          resulting_state: string | null;
          target_id: string;
          target_type: Database["public"]["Enums"]["moderation_target_type"];
        };
        ComputedFields: never;
        Insert: {
          action_type: string;
          actor_context?: string;
          actor_role?: Database["public"]["Enums"]["app_role"] | null;
          actor_user_id?: string | null;
          created_at?: string;
          id?: string;
          previous_state?: string | null;
          reason: string;
          resulting_state?: string | null;
          target_id: string;
          target_type: Database["public"]["Enums"]["moderation_target_type"];
        };
        Update: {
          action_type?: string;
          actor_context?: string;
          actor_role?: Database["public"]["Enums"]["app_role"] | null;
          actor_user_id?: string | null;
          created_at?: string;
          id?: string;
          previous_state?: string | null;
          reason?: string;
          resulting_state?: string | null;
          target_id?: string;
          target_type?: Database["public"]["Enums"]["moderation_target_type"];
        };
        Relationships: [];
      };
      pilot_areas: {
        Row: {
          boundary: unknown;
          boundary_enforcement_active: boolean;
          boundary_source: string | null;
          boundary_verification_notes: string | null;
          boundary_verified_at: string | null;
          code: string;
          country_code: string;
          coverage_center: unknown;
          coverage_center_latitude: number | null;
          coverage_center_longitude: number | null;
          coverage_mode: string;
          coverage_radius_meters: number | null;
          created_at: string;
          id: string;
          is_active: boolean;
          name_en: string;
          name_te: string;
          reporting_enabled: boolean;
          state_name: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          boundary?: unknown;
          boundary_enforcement_active?: boolean;
          boundary_source?: string | null;
          boundary_verification_notes?: string | null;
          boundary_verified_at?: string | null;
          code: string;
          country_code: string;
          coverage_center?: unknown;
          coverage_center_latitude?: number | null;
          coverage_center_longitude?: number | null;
          coverage_mode?: string;
          coverage_radius_meters?: number | null;
          created_at?: string;
          id?: string;
          is_active?: boolean;
          name_en: string;
          name_te: string;
          reporting_enabled?: boolean;
          state_name: string;
          updated_at?: string;
        };
        Update: {
          boundary?: unknown;
          boundary_enforcement_active?: boolean;
          boundary_source?: string | null;
          boundary_verification_notes?: string | null;
          boundary_verified_at?: string | null;
          code?: string;
          country_code?: string;
          coverage_center?: unknown;
          coverage_center_latitude?: number | null;
          coverage_center_longitude?: number | null;
          coverage_mode?: string;
          coverage_radius_meters?: number | null;
          created_at?: string;
          id?: string;
          is_active?: boolean;
          name_en?: string;
          name_te?: string;
          reporting_enabled?: boolean;
          state_name?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      profiles: {
        Row: {
          created_at: string;
          display_name: string | null;
          id: string;
          optional_privacy_consent_updated_at: string | null;
          optional_privacy_updates_consent: boolean;
          preferred_language: string;
          privacy_notice_acknowledged_at: string | null;
          terms_accepted_at: string | null;
          terms_accepted_version: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          display_name?: string | null;
          id: string;
          optional_privacy_consent_updated_at?: string | null;
          optional_privacy_updates_consent?: boolean;
          preferred_language?: string;
          privacy_notice_acknowledged_at?: string | null;
          terms_accepted_at?: string | null;
          terms_accepted_version?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          display_name?: string | null;
          id?: string;
          optional_privacy_consent_updated_at?: string | null;
          optional_privacy_updates_consent?: boolean;
          preferred_language?: string;
          privacy_notice_acknowledged_at?: string | null;
          terms_accepted_at?: string | null;
          terms_accepted_version?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      repair_claims: {
        Row: {
          after_image_id: string | null;
          before_after_comparison: Json | null;
          before_image_id: string | null;
          canonical_hazard_snapshot_id: string | null;
          claim_notes: string | null;
          claimant_id: string | null;
          claimed_repaired_at: string;
          client_idempotency_key: string | null;
          created_at: string;
          decided_at: string | null;
          decided_by: string | null;
          decision_reason: string | null;
          evidence_assessed_at: string | null;
          evidence_assessment_reasons: string[];
          evidence_assessment_status: string;
          evidence_processing_status: Database["public"]["Enums"]["evidence_processing_status"];
          expires_at: string | null;
          gps_accuracy_meters: number | null;
          hazard_id: string;
          id: string;
          lifecycle_episode: number;
          location_source: string;
          observed_latitude: number | null;
          observed_location: unknown;
          observed_longitude: number | null;
          pilot_area_id: string | null;
          pre_claim_hazard_lifecycle_status:
            Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          review_state: Database["public"]["Enums"]["repair_claim_review_state"];
          server_submitted_at: string;
          submission_state: string;
          submitted_at: string | null;
          updated_at: string;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          after_image_id?: string | null;
          before_after_comparison?: Json | null;
          before_image_id?: string | null;
          canonical_hazard_snapshot_id?: string | null;
          claim_notes?: string | null;
          claimant_id?: string | null;
          claimed_repaired_at?: string;
          client_idempotency_key?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_reason?: string | null;
          evidence_assessed_at?: string | null;
          evidence_assessment_reasons?: string[];
          evidence_assessment_status?: string;
          evidence_processing_status?: Database["public"]["Enums"]["evidence_processing_status"];
          expires_at?: string | null;
          gps_accuracy_meters?: number | null;
          hazard_id: string;
          id?: string;
          lifecycle_episode?: number;
          location_source?: string;
          observed_latitude?: number | null;
          observed_location?: unknown;
          observed_longitude?: number | null;
          pilot_area_id?: string | null;
          pre_claim_hazard_lifecycle_status?:
            Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          review_state?: Database["public"]["Enums"]["repair_claim_review_state"];
          server_submitted_at?: string;
          submission_state?: string;
          submitted_at?: string | null;
          updated_at?: string;
          withdrawn_at?: string | null;
        };
        Update: {
          after_image_id?: string | null;
          before_after_comparison?: Json | null;
          before_image_id?: string | null;
          canonical_hazard_snapshot_id?: string | null;
          claim_notes?: string | null;
          claimant_id?: string | null;
          claimed_repaired_at?: string;
          client_idempotency_key?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_reason?: string | null;
          evidence_assessed_at?: string | null;
          evidence_assessment_reasons?: string[];
          evidence_assessment_status?: string;
          evidence_processing_status?: Database["public"]["Enums"]["evidence_processing_status"];
          expires_at?: string | null;
          gps_accuracy_meters?: number | null;
          hazard_id?: string;
          id?: string;
          lifecycle_episode?: number;
          location_source?: string;
          observed_latitude?: number | null;
          observed_location?: unknown;
          observed_longitude?: number | null;
          pilot_area_id?: string | null;
          pre_claim_hazard_lifecycle_status?:
            Database["public"]["Enums"]["hazard_lifecycle_status"] | null;
          review_state?: Database["public"]["Enums"]["repair_claim_review_state"];
          server_submitted_at?: string;
          submission_state?: string;
          submitted_at?: string | null;
          updated_at?: string;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "repair_claims_after_image_id_fkey";
            columns: ["after_image_id"];
            isOneToOne: false;
            referencedRelation: "report_images";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_claims_before_image_id_fkey";
            columns: ["before_image_id"];
            isOneToOne: false;
            referencedRelation: "report_images";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_claims_canonical_hazard_snapshot_id_fkey";
            columns: ["canonical_hazard_snapshot_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_claims_canonical_hazard_snapshot_id_fkey";
            columns: ["canonical_hazard_snapshot_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_claims_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_claims_hazard_id_fkey";
            columns: ["hazard_id"];
            isOneToOne: false;
            referencedRelation: "published_hazards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_claims_pilot_area_id_fkey";
            columns: ["pilot_area_id"];
            isOneToOne: false;
            referencedRelation: "pilot_areas";
            referencedColumns: ["id"];
          },
        ];
      };
      repair_verifications: {
        Row: {
          created_at: string;
          edit_count: number;
          id: string;
          is_original_hazard_reporter: boolean;
          lifecycle_episode: number;
          observed_at: string;
          repair_claim_id: string;
          supporting_image_id: string | null;
          updated_at: string;
          verification_notes: string | null;
          verification_outcome: Database["public"]["Enums"]["repair_verification_outcome"];
          verifier_id: string | null;
          verifier_reputation_snapshot: string;
          vote_weight: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          edit_count?: number;
          id?: string;
          is_original_hazard_reporter?: boolean;
          lifecycle_episode?: number;
          observed_at: string;
          repair_claim_id: string;
          supporting_image_id?: string | null;
          updated_at?: string;
          verification_notes?: string | null;
          verification_outcome: Database["public"]["Enums"]["repair_verification_outcome"];
          verifier_id?: string | null;
          verifier_reputation_snapshot?: string;
          vote_weight?: number;
        };
        Update: {
          created_at?: string;
          edit_count?: number;
          id?: string;
          is_original_hazard_reporter?: boolean;
          lifecycle_episode?: number;
          observed_at?: string;
          repair_claim_id?: string;
          supporting_image_id?: string | null;
          updated_at?: string;
          verification_notes?: string | null;
          verification_outcome?: Database["public"]["Enums"]["repair_verification_outcome"];
          verifier_id?: string | null;
          verifier_reputation_snapshot?: string;
          vote_weight?: number;
        };
        Relationships: [
          {
            foreignKeyName: "repair_verifications_repair_claim_id_fkey";
            columns: ["repair_claim_id"];
            isOneToOne: false;
            referencedRelation: "repair_claims";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "repair_verifications_supporting_image_id_fkey";
            columns: ["supporting_image_id"];
            isOneToOne: false;
            referencedRelation: "report_images";
            referencedColumns: ["id"];
          },
        ];
      };
      report_images: {
        Row: {
          active_redacted_derivative_id: string | null;
          capture_source: string;
          created_at: string;
          evidence_role: string;
          exif_gps_detected: boolean | null;
          exif_metadata_detected: boolean | null;
          exif_orientation: number | null;
          exif_stripped: boolean;
          file_size_bytes: number;
          fingerprint_trust_state: string;
          fingerprint_verified_at: string | null;
          hazard_confirmation_id: string | null;
          height_px: number | null;
          id: string;
          mime_type: string;
          normalized_redaction_regions: Json | null;
          perceptual_hash: string | null;
          perceptual_hash_algorithm: string | null;
          privacy_reviewed_at: string | null;
          privacy_reviewed_by: string | null;
          privacy_status: Database["public"]["Enums"]["image_privacy_status"];
          public_display_approved: boolean;
          reopening_request_id: string | null;
          repair_claim_id: string | null;
          repair_verification_id: string | null;
          report_id: string | null;
          server_byte_size: number | null;
          server_decoded_height_px: number | null;
          server_decoded_width_px: number | null;
          server_perceptual_hash: string | null;
          server_sha256_checksum: string | null;
          server_validation_notes: string | null;
          sha256_checksum: string;
          storage_bucket: string;
          storage_object_path: string;
          updated_at: string;
          uploader_id: string | null;
          validation_status: Database["public"]["Enums"]["image_validation_status"];
          width_px: number | null;
        };
        ComputedFields: never;
        Insert: {
          active_redacted_derivative_id?: string | null;
          capture_source?: string;
          created_at?: string;
          evidence_role?: string;
          exif_gps_detected?: boolean | null;
          exif_metadata_detected?: boolean | null;
          exif_orientation?: number | null;
          exif_stripped?: boolean;
          file_size_bytes: number;
          fingerprint_trust_state?: string;
          fingerprint_verified_at?: string | null;
          hazard_confirmation_id?: string | null;
          height_px?: number | null;
          id?: string;
          mime_type: string;
          normalized_redaction_regions?: Json | null;
          perceptual_hash?: string | null;
          perceptual_hash_algorithm?: string | null;
          privacy_reviewed_at?: string | null;
          privacy_reviewed_by?: string | null;
          privacy_status?: Database["public"]["Enums"]["image_privacy_status"];
          public_display_approved?: boolean;
          reopening_request_id?: string | null;
          repair_claim_id?: string | null;
          repair_verification_id?: string | null;
          report_id?: string | null;
          server_byte_size?: number | null;
          server_decoded_height_px?: number | null;
          server_decoded_width_px?: number | null;
          server_perceptual_hash?: string | null;
          server_sha256_checksum?: string | null;
          server_validation_notes?: string | null;
          sha256_checksum: string;
          storage_bucket: string;
          storage_object_path: string;
          updated_at?: string;
          uploader_id?: string | null;
          validation_status?: Database["public"]["Enums"]["image_validation_status"];
          width_px?: number | null;
        };
        Update: {
          active_redacted_derivative_id?: string | null;
          capture_source?: string;
          created_at?: string;
          evidence_role?: string;
          exif_gps_detected?: boolean | null;
          exif_metadata_detected?: boolean | null;
          exif_orientation?: number | null;
          exif_stripped?: boolean;
          file_size_bytes?: number;
          fingerprint_trust_state?: string;
          fingerprint_verified_at?: string | null;
          hazard_confirmation_id?: string | null;
          height_px?: number | null;
          id?: string;
          mime_type?: string;
          normalized_redaction_regions?: Json | null;
          perceptual_hash?: string | null;
          perceptual_hash_algorithm?: string | null;
          privacy_reviewed_at?: string | null;
          privacy_reviewed_by?: string | null;
          privacy_status?: Database["public"]["Enums"]["image_privacy_status"];
          public_display_approved?: boolean;
          reopening_request_id?: string | null;
          repair_claim_id?: string | null;
          repair_verification_id?: string | null;
          report_id?: string | null;
          server_byte_size?: number | null;
          server_decoded_height_px?: number | null;
          server_decoded_width_px?: number | null;
          server_perceptual_hash?: string | null;
          server_sha256_checksum?: string | null;
          server_validation_notes?: string | null;
          sha256_checksum?: string;
          storage_bucket?: string;
          storage_object_path?: string;
          updated_at?: string;
          uploader_id?: string | null;
          validation_status?: Database["public"]["Enums"]["image_validation_status"];
          width_px?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "report_images_hazard_confirmation_id_fkey";
            columns: ["hazard_confirmation_id"];
            isOneToOne: false;
            referencedRelation: "hazard_confirmations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_images_reopening_request_id_fkey";
            columns: ["reopening_request_id"];
            isOneToOne: false;
            referencedRelation: "hazard_reopening_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_images_repair_claim_id_fkey";
            columns: ["repair_claim_id"];
            isOneToOne: false;
            referencedRelation: "repair_claims";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_images_repair_verification_id_fkey";
            columns: ["repair_verification_id"];
            isOneToOne: false;
            referencedRelation: "repair_verifications";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "report_images_report_id_fkey";
            columns: ["report_id"];
            isOneToOne: false;
            referencedRelation: "hazard_reports";
            referencedColumns: ["id"];
          },
        ];
      };
      user_reputation: {
        Row: {
          created_at: string;
          last_moderation_action_id: string | null;
          last_recalculated_at: string | null;
          last_verification_event_id: string | null;
          reputation_score: number;
          reputation_state: string;
          restricted_by: string | null;
          restriction_expires_at: string | null;
          restriction_reason: string | null;
          updated_at: string;
          user_id: string;
          verified_repairs_count: number;
          verified_reports_count: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          last_moderation_action_id?: string | null;
          last_recalculated_at?: string | null;
          last_verification_event_id?: string | null;
          reputation_score?: number;
          reputation_state?: string;
          restricted_by?: string | null;
          restriction_expires_at?: string | null;
          restriction_reason?: string | null;
          updated_at?: string;
          user_id: string;
          verified_repairs_count?: number;
          verified_reports_count?: number;
        };
        Update: {
          created_at?: string;
          last_moderation_action_id?: string | null;
          last_recalculated_at?: string | null;
          last_verification_event_id?: string | null;
          reputation_score?: number;
          reputation_state?: string;
          restricted_by?: string | null;
          restriction_expires_at?: string | null;
          restriction_reason?: string | null;
          updated_at?: string;
          user_id?: string;
          verified_repairs_count?: number;
          verified_reports_count?: number;
        };
        Relationships: [
          {
            foreignKeyName: "fk_user_reputation_last_moderation_action";
            columns: ["last_moderation_action_id"];
            isOneToOne: false;
            referencedRelation: "moderation_actions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "fk_user_reputation_last_verification_event";
            columns: ["last_verification_event_id"];
            isOneToOne: false;
            referencedRelation: "hazard_events";
            referencedColumns: ["id"];
          },
        ];
      };
      user_roles: {
        Row: {
          assigned_at: string;
          assigned_by: string | null;
          assignment_reason: string | null;
          created_at: string;
          id: string;
          revoked_at: string | null;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_at?: string;
          assigned_by?: string | null;
          assignment_reason?: string | null;
          created_at?: string;
          id?: string;
          revoked_at?: string | null;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        Update: {
          assigned_at?: string;
          assigned_by?: string | null;
          assignment_reason?: string | null;
          created_at?: string;
          id?: string;
          revoked_at?: string | null;
          role?: Database["public"]["Enums"]["app_role"];
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      published_hazards: {
        Row: {
          category_code: string;
          category_id: string;
          category_translation_key: string;
          confidence_status: string;
          created_at: string;
          estimated_severity: number | null;
          evidence_confidence: number | null;
          first_observed_at: string;
          id: string;
          independent_confirmation_count: number;
          last_observed_at: string;
          latitude: number;
          lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location: unknown;
          location_accuracy_meters: number | null;
          longitude: number;
          pilot_area_id: string | null;
          report_count: number;
          severity_uncertainty: string;
          updated_at: string;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "hazards_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "hazard_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hazards_pilot_area_id_fkey";
            columns: ["pilot_area_id"];
            isOneToOne: false;
            referencedRelation: "pilot_areas";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Functions: {
      get_anonymous_reporting_public_status: {
        Args: Record<PropertyKey, never>;
        Returns: {
          is_enabled: boolean;
          max_image_bytes: number;
          max_reports_per_ip_per_day: number;
          next_reset_at: string;
          reset_timezone: string;
        }[];
      };
      begin_verification_evidence_upload: {
        Args: { p_target_id: string; p_target_kind: string };
        Returns: {
          expires_at: string;
          storage_bucket: string;
          storage_object_prefix: string;
          upload_id: string;
        }[];
      };
      check_point_in_india_coverage: {
        Args: { p_latitude: number; p_longitude: number };
        Returns: boolean;
      };
      create_hazard_report_draft: {
        Args: {
          p_category_id: string;
          p_client_captured_at?: string;
          p_description?: string;
          p_gps_accuracy_meters?: number;
          p_idempotency_key: string;
          p_image_extension?: string;
          p_landmark_note?: string;
          p_latitude: number;
          p_location_source?: string;
          p_longitude: number;
        };
        Returns: {
          already_submitted: boolean;
          expires_at: string;
          moderation_state: Database["public"]["Enums"]["moderation_publication_status"];
          report_id: string;
          storage_bucket: string;
          submission_state: string;
          suggested_object_path: string;
        }[];
      };
      create_repair_claim_draft: {
        Args: {
          p_claim_notes?: string;
          p_gps_accuracy_meters?: number;
          p_hazard_id: string;
          p_idempotency_key: string;
          p_image_extension?: string;
          p_latitude?: number;
          p_location_source?: string;
          p_longitude?: number;
        };
        Returns: {
          already_submitted: boolean;
          hazard_id: string;
          repair_claim_id: string;
          storage_bucket: string;
          submission_state: string;
          suggested_object_path: string;
        }[];
      };
      discard_draft_hazard_report: { Args: { p_report_id: string }; Returns: boolean };
      discard_draft_repair_claim: { Args: { p_repair_claim_id: string }; Returns: boolean };
      finalize_hazard_report: {
        Args: {
          p_capture_source?: string;
          p_height_px: number;
          p_mime_type: string;
          p_perceptual_hash?: string;
          p_perceptual_hash_algorithm?: string;
          p_report_id: string;
          p_sha256_checksum: string;
          p_storage_object_path: string;
          p_width_px: number;
        };
        Returns: {
          already_submitted: boolean;
          file_size_bytes: number;
          image_id: string;
          matching_status: string;
          moderation_state: Database["public"]["Enums"]["moderation_publication_status"];
          report_id: string;
          submission_state: string;
          submitted_at: string;
        }[];
      };
      finalize_repair_claim: {
        Args: {
          p_capture_source?: string;
          p_claimed_repaired_at?: string;
          p_height_px: number;
          p_mime_type: string;
          p_perceptual_hash?: string;
          p_perceptual_hash_algorithm?: string;
          p_repair_claim_id: string;
          p_sha256_checksum: string;
          p_storage_object_path: string;
          p_width_px: number;
        };
        Returns: {
          already_submitted: boolean;
          file_size_bytes: number;
          hazard_id: string;
          image_id: string;
          repair_claim_id: string;
          review_state: Database["public"]["Enums"]["repair_claim_review_state"];
          submission_state: string;
          submitted_at: string;
        }[];
      };
      find_published_hazards_in_bbox: {
        Args: {
          p_category_ids?: string[];
          p_lifecycle_statuses?: Database["public"]["Enums"]["hazard_lifecycle_status"][];
          p_limit?: number;
          p_max_lat: number;
          p_max_lng: number;
          p_min_lat: number;
          p_min_lng: number;
          p_offset?: number;
        };
        Returns: {
          category_code: string;
          category_id: string;
          category_translation_key: string;
          confidence_status: string;
          estimated_severity: number;
          evidence_confidence: number;
          first_observed_at: string;
          id: string;
          independent_confirmation_count: number;
          last_observed_at: string;
          latitude: number;
          lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location_accuracy_meters: number;
          longitude: number;
          pilot_area_id: string;
          report_count: number;
          severity_uncertainty: string;
          total_matching: number;
          updated_at: string;
        }[];
      };
      find_published_hazards_within_meters: {
        Args: {
          p_category_id?: string;
          p_latitude: number;
          p_limit?: number;
          p_longitude: number;
          p_radius_meters?: number;
        };
        Returns: {
          category_id: string;
          confidence_status: string;
          distance_meters: number;
          estimated_severity: number;
          evidence_confidence: number;
          first_observed_at: string;
          id: string;
          independent_confirmation_count: number;
          last_observed_at: string;
          latitude: number;
          lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location_accuracy_meters: number;
          longitude: number;
          pilot_area_id: string;
          report_count: number;
          severity_uncertainty: string;
        }[];
      };
      get_hazard_community_verification_summary: {
        Args: { p_hazard_id: string };
        Returns: {
          can_verify: boolean;
          consequential_block_reason: string;
          consequential_eligible: boolean;
          eligibility_reason: string;
          has_my_supporting_photo: boolean;
          has_open_conflict: boolean;
          hazard_id: string;
          incorrect_info_count: number;
          independent_confirmation_count: number;
          is_original_reporter: boolean;
          my_note: string;
          my_stance: string;
          my_updated_at: string;
          required_confirmations: number;
          still_exists_count: number;
        }[];
      };
      get_hazard_lifecycle_history: {
        Args: { p_hazard_id: string };
        Returns: {
          actor_role_snapshot: string;
          event_id: string;
          event_type: Database["public"]["Enums"]["hazard_event_type"];
          lifecycle_episode: number;
          new_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          occurred_at: string;
          previous_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          summary_code: string;
        }[];
      };
      get_hazard_repair_status_and_verifications: {
        Args: { p_hazard_id: string };
        Returns: {
          active_claim_evidence_status: string;
          active_claim_id: string;
          active_claim_notes: string;
          active_claim_review_state: Database["public"]["Enums"]["repair_claim_review_state"];
          active_claim_submitted_at: string;
          can_request_reopening: boolean;
          can_submit_repair_claim: boolean;
          can_verify_repair: boolean;
          confirmed_repaired_count: number;
          current_lifecycle_episode: number;
          has_pending_reopening_request: boolean;
          hazard_id: string;
          hazard_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          incomplete_repair_count: number;
          inconclusive_count: number;
          is_my_active_claim: boolean;
          last_reopened_at: string;
          my_verification_notes: string;
          my_verification_outcome: Database["public"]["Enums"]["repair_verification_outcome"];
          pending_reopening_count: number;
          reopen_block_reason: string;
          reopen_count: number;
          required_reopen_confirmations: number;
          required_repair_confirmations: number;
          resolved_at: string;
          still_damaged_count: number;
          submit_claim_block_reason: string;
          verify_block_reason: string;
        }[];
      };
      get_my_hazard_report_detail: {
        Args: { p_report_id: string };
        Returns: {
          capture_source: string;
          category_code: string;
          category_id: string;
          category_name_en: string;
          category_name_te: string;
          category_translation_key: string;
          created_at: string;
          description: string;
          evidence_assessed_at: string;
          evidence_assessment_reasons: string[];
          evidence_assessment_status: string;
          evidence_processing_status: Database["public"]["Enums"]["evidence_processing_status"];
          exif_stripped: boolean;
          file_size_bytes: number;
          gps_accuracy_meters: number;
          hazard_id: string;
          height_px: number;
          image_id: string;
          landmark_note: string;
          linked_public_hazard_id: string;
          location_source: string;
          matching_evaluated_at: string;
          matching_status: string;
          mime_type: string;
          moderation_state: Database["public"]["Enums"]["moderation_publication_status"];
          pilot_area_code: string;
          pilot_area_id: string;
          privacy_status: Database["public"]["Enums"]["image_privacy_status"];
          report_id: string;
          reported_latitude: number;
          reported_longitude: number;
          storage_bucket: string;
          storage_object_path: string;
          submission_state: string;
          submitted_at: string;
          validation_status: Database["public"]["Enums"]["image_validation_status"];
          width_px: number;
        }[];
      };
      get_my_hazard_reports: {
        Args: { p_limit?: number; p_offset?: number };
        Returns: {
          capture_source: string;
          category_code: string;
          category_id: string;
          category_name_en: string;
          category_name_te: string;
          category_translation_key: string;
          created_at: string;
          description: string;
          evidence_assessed_at: string;
          evidence_assessment_reasons: string[];
          evidence_assessment_status: string;
          evidence_processing_status: Database["public"]["Enums"]["evidence_processing_status"];
          exif_stripped: boolean;
          file_size_bytes: number;
          gps_accuracy_meters: number;
          hazard_id: string;
          height_px: number;
          image_id: string;
          landmark_note: string;
          linked_public_hazard_id: string;
          location_source: string;
          matching_evaluated_at: string;
          matching_status: string;
          mime_type: string;
          moderation_state: Database["public"]["Enums"]["moderation_publication_status"];
          pilot_area_code: string;
          pilot_area_id: string;
          privacy_status: Database["public"]["Enums"]["image_privacy_status"];
          report_id: string;
          reported_latitude: number;
          reported_longitude: number;
          storage_bucket: string;
          storage_object_path: string;
          submission_state: string;
          submitted_at: string;
          total_count: number;
          validation_status: Database["public"]["Enums"]["image_validation_status"];
          width_px: number;
        }[];
      };
      get_my_privacy_and_content_reports: {
        Args: Record<PropertyKey, never>;
        Returns: {
          created_at: string;
          details: string;
          report_category: string;
          report_id: string;
          resolution_summary: string;
          reviewed_at: string;
          status: string;
          target_hazard_id: string;
          target_type: string;
        }[];
      };
      get_my_reopening_requests: {
        Args: { p_limit?: number; p_offset?: number };
        Returns: {
          category_code: string;
          category_name_en: string;
          category_name_te: string;
          created_at: string;
          decided_at: string;
          decision_reason: string;
          hazard_id: string;
          hazard_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          reason_code: string;
          request_id: string;
          request_notes: string;
          review_state: string;
          total_count: number;
        }[];
      };
      get_my_repair_claims: {
        Args: { p_limit?: number; p_offset?: number };
        Returns: {
          category_code: string;
          category_name_en: string;
          category_name_te: string;
          claim_notes: string;
          claimed_repaired_at: string;
          decided_at: string;
          decision_reason: string;
          evidence_assessment_reasons: string[];
          evidence_assessment_status: string;
          evidence_processing_status: Database["public"]["Enums"]["evidence_processing_status"];
          hazard_id: string;
          hazard_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          repair_claim_id: string;
          review_state: Database["public"]["Enums"]["repair_claim_review_state"];
          storage_bucket: string;
          storage_object_path: string;
          submission_state: string;
          submitted_at: string;
          total_count: number;
        }[];
      };
      get_my_reporting_eligibility: {
        Args: Record<PropertyKey, never>;
        Returns: {
          active_drafts: number;
          coverage_center_latitude: number;
          coverage_center_longitude: number;
          coverage_mode: string;
          coverage_radius_meters: number;
          eligibility_reason: string;
          is_eligible: boolean;
          max_active_drafts: number;
          max_image_bytes: number;
          max_reports_per_day: number;
          max_reports_per_hour: number;
          pilot_area_code: string;
          pilot_area_id: string;
          public_reporting_enabled: boolean;
          reports_last_day: number;
          reports_last_hour: number;
        }[];
      };
      get_public_analytics_category_breakdown: {
        Args: { p_category_id?: string; p_date_from?: string; p_date_to?: string };
        Returns: {
          active_hazards: number;
          category_code: string;
          category_id: string;
          category_name_en: string;
          category_name_te: string;
          category_translation_key: string;
          display_order: number;
          disputed_hazards: number;
          recurring_hazards: number;
          repair_reported_hazards: number;
          resolved_hazards: number;
          stale_hazards: number;
          total_hazards: number;
          total_reopen_episodes: number;
        }[];
      };
      get_public_analytics_hotspots: {
        Args: {
          p_category_id?: string;
          p_date_from?: string;
          p_date_to?: string;
          p_limit?: number;
        };
        Returns: {
          active_count: number;
          cell_key: string;
          center_latitude: number;
          center_longitude: number;
          disputed_count: number;
          hazard_count: number;
          latest_observed_at: string;
          recurring_count: number;
          repair_pending_count: number;
          representative_hazard_id: string;
          resolved_count: number;
          stale_count: number;
          top_category_code: string;
          top_category_name_en: string;
          top_category_name_te: string;
        }[];
      };
      get_public_analytics_overview: {
        Args: { p_category_id?: string; p_date_from?: string; p_date_to?: string };
        Returns: {
          active_and_disputed_hazards: number;
          active_open_hazards: number;
          community_confirmed_hazards: number;
          community_resolved_hazards: number;
          disputed_hazards: number;
          median_hours_to_community_resolution: number;
          recurring_hazards: number;
          repair_claims_awaiting_verification: number;
          repair_reported_hazards: number;
          resolved_sample_count: number;
          stale_hazards: number;
          submitted_published_reports: number;
          total_published_hazards: number;
        }[];
      };
      get_public_analytics_trends: {
        Args: { p_category_id?: string; p_date_from?: string; p_date_to?: string };
        Returns: {
          bucket_date: string;
          bucket_granularity: string;
          community_resolved_count: number;
          published_hazards_count: number;
          published_reports_count: number;
          repair_claims_submitted_count: number;
        }[];
      };
      get_public_recurring_hazards: {
        Args: {
          p_category_id?: string;
          p_date_from?: string;
          p_date_to?: string;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: {
          category_code: string;
          category_id: string;
          category_name_en: string;
          category_name_te: string;
          current_lifecycle_episode: number;
          hazard_id: string;
          last_observed_at: string;
          latest_reopened_at: string;
          latitude: number;
          lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location_accuracy_meters: number;
          longitude: number;
          previous_resolution_dates: string[];
          reopen_count: number;
          total_count: number;
        }[];
      };
      get_published_hazard_detail: {
        Args: { p_hazard_id: string };
        Returns: {
          category_code: string;
          category_id: string;
          category_name_en: string;
          category_name_te: string;
          category_translation_key: string;
          confidence_status: string;
          estimated_severity: number;
          evidence_confidence: number;
          first_observed_at: string;
          id: string;
          independent_confirmation_count: number;
          last_observed_at: string;
          latitude: number;
          lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          location_accuracy_meters: number;
          longitude: number;
          pilot_area_id: string;
          report_count: number;
          severity_uncertainty: string;
          updated_at: string;
        }[];
      };
      privacy_service_anonymize_user: {
        Args: {
          p_deletion_mode?: string;
          p_purged_storage_objects_count?: number;
          p_user_id: string;
        };
        Returns: {
          anonymized_records: number;
          audit_log_id: string;
          deleted_draft_reports: number;
          purged_storage_objects: number;
        }[];
      };
      privacy_service_list_user_storage: {
        Args: { p_user_id: string };
        Returns: {
          bucket_id: string;
          object_path: string;
        }[];
      };
      record_my_legal_onboarding: {
        Args: { p_optional_privacy_consent?: boolean; p_terms_version: string };
        Returns: {
          optional_privacy_consent_updated_at: string;
          optional_privacy_updates_consent: boolean;
          privacy_notice_acknowledged_at: string;
          profile_id: string;
          terms_accepted_at: string;
          terms_accepted_version: string;
        }[];
      };
      retry_my_report_matching: {
        Args: { p_report_id: string };
        Returns: {
          matching_evaluated_at: string;
          matching_status: string;
          report_id: string;
        }[];
      };
      submit_hazard_reopening_request: {
        Args: {
          p_evidence?: Json;
          p_evidence_report_id?: string;
          p_hazard_id: string;
          p_notes?: string;
          p_reason_code?: string;
        };
        Returns: {
          created_at: string;
          hazard_id: string;
          request_id: string;
          review_state: string;
        }[];
      };
      submit_hazard_verification: {
        Args: { p_evidence?: Json; p_hazard_id: string; p_note?: string; p_stance: string };
        Returns: {
          hazard_id: string;
          incorrect_info_count: number;
          independent_confirmation_count: number;
          is_counted_independent: boolean;
          my_note: string;
          my_stance: string;
          still_exists_count: number;
          updated_at: string;
        }[];
      };
      submit_privacy_or_content_report: {
        Args: {
          p_contact_email?: string;
          p_details: string;
          p_report_category: string;
          p_target_hazard_id?: string;
          p_target_type: string;
        };
        Returns: {
          created_at: string;
          report_id: string;
          status: string;
        }[];
      };
      submit_repair_verification: {
        Args: {
          p_evidence?: Json;
          p_note?: string;
          p_outcome: Database["public"]["Enums"]["repair_verification_outcome"];
          p_repair_claim_id: string;
        };
        Returns: {
          confirmed_repaired_count: number;
          hazard_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          incomplete_repair_count: number;
          inconclusive_count: number;
          my_outcome: Database["public"]["Enums"]["repair_verification_outcome"];
          repair_claim_id: string;
          review_state: Database["public"]["Enums"]["repair_claim_review_state"];
          still_damaged_count: number;
          updated_at: string;
        }[];
      };
      update_my_privacy_preferences: {
        Args: { p_optional_privacy_consent: boolean };
        Returns: {
          optional_privacy_consent_updated_at: string;
          optional_privacy_updates_consent: boolean;
          profile_id: string;
        }[];
      };
      withdraw_my_repair_claim: {
        Args: { p_reason?: string; p_repair_claim_id: string };
        Returns: {
          hazard_id: string;
          hazard_lifecycle_status: Database["public"]["Enums"]["hazard_lifecycle_status"];
          repair_claim_id: string;
          submission_state: string;
        }[];
      };
      worker_claim_evidence_jobs: {
        Args: { p_lease_seconds?: number; p_limit?: number; p_worker_id: string };
        Returns: {
          attempt_count: number;
          client_height_px: number;
          client_perceptual_hash: string;
          client_width_px: number;
          expected_file_size_bytes: number;
          expected_mime_type: string;
          expected_sha256: string;
          image_id: string;
          job_id: string;
          job_kind: string;
          lease_token: string;
          max_attempts: number;
          repair_claim_id: string;
          report_id: string;
          storage_bucket: string;
          storage_object_path: string;
        }[];
      };
      worker_complete_evidence_job: {
        Args: {
          p_actual_byte_size?: number;
          p_cpu_ms?: number;
          p_decoded_height?: number;
          p_decoded_width?: number;
          p_dhash_algorithm?: string;
          p_error_code?: string;
          p_error_summary?: string;
          p_exif_gps_present?: boolean;
          p_exif_orientation?: number;
          p_exif_present?: boolean;
          p_job_id: string;
          p_lease_token: string;
          p_outcome: string;
          p_server_dhash?: string;
          p_server_sha256?: string;
          p_wall_ms?: number;
        };
        Returns: {
          evidence_assessment_status: string;
          fingerprint_trust_state: string;
          job_id: string;
          job_status: string;
          matching_status: string;
          report_id: string;
        }[];
      };
    };
    Enums: {
      app_role: "citizen" | "moderator" | "administrator";
      evidence_processing_status: "pending" | "processing" | "processed" | "failed" | "rejected";
      hazard_confirmation_type:
        "still_present" | "severity_higher" | "severity_lower" | "not_found_dispute";
      hazard_event_type:
        | "hazard_created"
        | "independent_confirmation"
        | "hazard_verified"
        | "status_changed"
        | "duplicate_merged"
        | "duplicate_split"
        | "repair_claimed"
        | "repair_verified"
        | "hazard_reopened"
        | "recurring_damage"
        | "moderation_decided";
      hazard_lifecycle_status:
        | "reported"
        | "verified_active"
        | "repair_reported"
        | "awaiting_verification"
        | "repair_verified"
        | "stale"
        | "reopened"
        | "rejected";
      image_privacy_status:
        "unprocessed" | "redaction_pending" | "redacted" | "clean_verified" | "rejected_privacy";
      image_validation_status: "pending" | "validated" | "rejected_format" | "rejected_policy";
      moderation_publication_status:
        "pending_review" | "published" | "held" | "rejected" | "archived";
      moderation_target_type:
        | "hazard"
        | "hazard_report"
        | "report_image"
        | "repair_claim"
        | "repair_verification"
        | "user_account";
      repair_claim_review_state:
        "pending_verification" | "under_review" | "verified" | "disputed" | "rejected";
      repair_verification_outcome:
        "confirmed_repaired" | "incomplete_repair" | "still_damaged" | "inconclusive";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      app_role: ["citizen", "moderator", "administrator"],
      evidence_processing_status: ["pending", "processing", "processed", "failed", "rejected"],
      hazard_confirmation_type: [
        "still_present",
        "severity_higher",
        "severity_lower",
        "not_found_dispute",
      ],
      hazard_event_type: [
        "hazard_created",
        "independent_confirmation",
        "hazard_verified",
        "status_changed",
        "duplicate_merged",
        "duplicate_split",
        "repair_claimed",
        "repair_verified",
        "hazard_reopened",
        "recurring_damage",
        "moderation_decided",
      ],
      hazard_lifecycle_status: [
        "reported",
        "verified_active",
        "repair_reported",
        "awaiting_verification",
        "repair_verified",
        "stale",
        "reopened",
        "rejected",
      ],
      image_privacy_status: [
        "unprocessed",
        "redaction_pending",
        "redacted",
        "clean_verified",
        "rejected_privacy",
      ],
      image_validation_status: ["pending", "validated", "rejected_format", "rejected_policy"],
      moderation_publication_status: [
        "pending_review",
        "published",
        "held",
        "rejected",
        "archived",
      ],
      moderation_target_type: [
        "hazard",
        "hazard_report",
        "report_image",
        "repair_claim",
        "repair_verification",
        "user_account",
      ],
      repair_claim_review_state: [
        "pending_verification",
        "under_review",
        "verified",
        "disputed",
        "rejected",
      ],
      repair_verification_outcome: [
        "confirmed_repaired",
        "incomplete_repair",
        "still_damaged",
        "inconclusive",
      ],
    },
  },
} as const;

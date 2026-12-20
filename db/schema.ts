import {
  numeric,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const businesses = pgTable(
  "businesses",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    timeZone: text("time_zone").notNull().default("UTC"),
    voiceMode: text("voice_mode").notNull().default("disabled"),
    accentColor: text("accent_color").notNull().default("#0e7c5b"),
    voiceForwardingE164: text("voice_forwarding_e164"),
    voiceRingTimeoutSeconds: integer("voice_ring_timeout_seconds").notNull().default(20),
    businessHours: jsonb("business_hours").$type<Record<string, [string, string] | null> | null>(),
    afterHoursBehavior: text("after_hours_behavior").notNull().default("voicemail"),
    voicemailGreetingUrl: text("voicemail_greeting_url"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [uniqueIndex("businesses_slug_uidx").on(table.slug)],
);

export const businessMemberships = pgTable(
  "business_memberships",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    userId: text("user_id").notNull(),
    role: text("role").notNull().default("member"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("business_memberships_business_user_uidx").on(table.businessId, table.userId),
    index("business_memberships_user_status_idx").on(table.userId, table.status),
  ],
);

export const businessMembershipInvites = pgTable(
  "business_membership_invites",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    email: text("email").notNull(),
    role: text("role").notNull().default("member"),
    claimedUserId: text("claimed_user_id"),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    tokenHash: text("token_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [uniqueIndex("business_membership_invites_business_email_uidx").on(table.businessId, table.email),
    index("business_membership_invites_email_idx").on(table.email)],
);

export const businessPhoneNumbers = pgTable(
  "business_phone_numbers",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    phoneE164: text("phone_e164").notNull(),
    twilioPhoneNumberSid: text("twilio_phone_number_sid"),
    voiceEnabled: boolean("voice_enabled").notNull().default(true),
    smsEnabled: boolean("sms_enabled").notNull().default(true),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("business_phone_numbers_e164_uidx").on(table.phoneE164),
  ],
);

export const operatorVoiceProfiles = pgTable("operator_voice_profiles", {
  userId: text("user_id").primaryKey(),
  callbackPhoneE164: text("callback_phone_e164"),
  cellularCallingEnabled: boolean("cellular_calling_enabled").notNull().default(false),
  preferredCallMode: text("preferred_call_mode"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const userWorkspacePreferences = pgTable("user_workspace_preferences", {
  userId: text("user_id").primaryKey(),
  lastBusinessId: uuid("last_business_id").references(() => businesses.id),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const mobileAuthCodes = pgTable("mobile_auth_codes", {
  codeHash: text("code_hash").primaryKey(),
  userId: text("user_id").notNull(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const mobileSessions = pgTable("mobile_sessions", {
  id: uuid("id").primaryKey(),
  userId: text("user_id").notNull(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  accessHash: text("access_hash").notNull(),
  refreshHash: text("refresh_hash").notNull(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true, mode: "date" }).notNull(),
  refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true, mode: "date" }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
}, (table) => [
  uniqueIndex("mobile_sessions_access_hash_uidx").on(table.accessHash),
  uniqueIndex("mobile_sessions_refresh_hash_uidx").on(table.refreshHash),
  index("mobile_sessions_user_idx").on(table.userId),
]);

export const mobileFallbackClaims = pgTable("mobile_fallback_claims", {
  nativeCallId: uuid("native_call_id").primaryKey().references(() => calls.id),
  cellularClientCallId: uuid("cellular_client_call_id").notNull(),
  userId: text("user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    messageRevision: numeric("message_revision", { precision: 30, scale: 0 }).notNull().default("0"),
    remotePhoneE164: text("remote_phone_e164").notNull(),
    displayName: text("display_name"),
    lastMessagePreview: text("last_message_preview"),
    lastMessageDirection: text("last_message_direction"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true, mode: "date" }),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true, mode: "date" }),
    optOutType: text("opt_out_type"),
    assignedToUserId: text("assigned_to_user_id"),
    assignedToName: text("assigned_to_name"),
    status: text("status").notNull().default("open"),
    pinnedAt: timestamp("pinned_at", { withTimezone: true, mode: "date" }),
    priority: text("priority").notNull().default("normal"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("conversations_business_phone_uidx").on(table.businessId, table.remotePhoneE164),
    index("conversations_inbox_page_idx").on(table.businessId, table.lastMessageAt.desc(), table.updatedAt.desc(), table.id.desc()),
    index("conversations_business_last_message_idx").on(table.businessId, table.lastMessageAt),
    index("conversations_last_message_at_idx").on(table.lastMessageAt),
    index("conversations_display_name_idx").on(table.displayName),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    direction: text("direction").notNull(),
    body: text("body").notNull(),
    twilioSid: text("twilio_sid"),
    clientRequestId: text("client_request_id"),
    providerStatus: text("provider_status").notNull(),
    numSegments: integer("num_segments"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    sentByUserId: text("sent_by_user_id"),
    sentByName: text("sent_by_name"),
    numMedia: integer("num_media").notNull().default(0),
    media: jsonb("media").$type<Array<{ contentType: string; index: number; attachmentId?: string }>>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    providerCreatedAt: timestamp("provider_created_at", { withTimezone: true, mode: "date" }),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("messages_twilio_sid_uidx").on(table.twilioSid),
    uniqueIndex("messages_client_request_id_uidx").on(table.clientRequestId),
    index("messages_thread_page_idx").on(table.conversationId, table.createdAt.desc(), table.id.desc()),
    index("messages_conversation_created_idx").on(table.conversationId, table.createdAt),
    index("messages_business_created_idx").on(table.businessId, table.createdAt),
    index("messages_provider_status_idx").on(table.providerStatus),
  ],
);

export const calls = pgTable(
  "calls",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    businessPhoneNumberId: uuid("business_phone_number_id").references(() => businessPhoneNumbers.id),
    callerIdE164: text("caller_id_e164"),
    operatorCallbackLast4: text("operator_callback_last4"),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    clientCallId: text("client_call_id").notNull(),
    twilioParentSid: text("twilio_parent_sid"),
    twilioChildSid: text("twilio_child_sid"),
    cellularBridgeMode: text("cellular_bridge_mode"),
    conferenceName: text("conference_name"),
    conferenceSid: text("conference_sid"),
    customerDialRequestedAt: timestamp("customer_dial_requested_at", { withTimezone: true, mode: "date" }),
    cellularQuality: jsonb("cellular_quality").$type<import("@/lib/voice/cellular-quality").CellularQuality | null>(),
    remotePhoneE164: text("remote_phone_e164").notNull(),
    direction: text("direction").notNull().default("outbound"),
    kind: text("kind").notNull().default("human"),
    mode: text("mode").notNull().default("browser"),
    qualitySummary: jsonb("quality_summary").$type<import("@/lib/voice/quality").CallQualitySummary | null>(),
    status: text("status").notNull().default("initiated"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    answeredAt: timestamp("answered_at", { withTimezone: true, mode: "date" }),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
    durationSeconds: integer("duration_seconds"),
    initiatedByUserId: text("initiated_by_user_id"),
    initiatedByName: text("initiated_by_name"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("calls_client_call_id_uidx").on(table.clientCallId),
    uniqueIndex("calls_twilio_parent_sid_uidx").on(table.twilioParentSid),
    uniqueIndex("calls_twilio_child_sid_uidx").on(table.twilioChildSid),
    uniqueIndex("calls_conference_name_uidx").on(table.conferenceName),
    index("calls_conversation_idx").on(table.conversationId),
    index("calls_status_idx").on(table.status),
    index("calls_remote_phone_idx").on(table.remotePhoneE164),
    index("calls_business_created_idx").on(table.businessId, table.createdAt),
  ],
);

export const conversationReads = pgTable(
  "conversation_reads",
  {
    userId: text("user_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    lastReadAt: timestamp("last_read_at", { withTimezone: true, mode: "date" }).notNull(),
    lastReadMessageId: uuid("last_read_message_id"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.conversationId] })],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    lastDeliveryStatus: integer("last_delivery_status"),
    lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true, mode: "date" }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("push_subscriptions_endpoint_uidx").on(table.endpoint),
    index("push_subscriptions_user_id_idx").on(table.userId),
  ],
);

export const sendRequests = pgTable(
  "send_requests",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    clientRequestId: text("client_request_id").notNull(),
    userId: text("user_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    destinationE164: text("destination_e164").notNull(),
    body: text("body").notNull(),
    bodyHash: text("body_hash").notNull(),
    state: text("state").notNull(),
    twilioSid: text("twilio_sid"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
    providerAttemptedAt: timestamp("provider_attempted_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("send_requests_client_request_id_uidx").on(table.clientRequestId),
    uniqueIndex("send_requests_twilio_sid_uidx").on(table.twilioSid),
    index("send_requests_conversation_idx").on(table.conversationId),
    index("send_requests_state_idx").on(table.state),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id"),
    userId: text("user_id"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    outcome: text("outcome").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("audit_events_created_at_idx").on(table.createdAt)],
);

export const rateLimitEvents = pgTable(
  "rate_limit_events",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id").notNull(),
    conversationId: uuid("conversation_id"),
    kind: text("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    index("rate_limit_events_user_created_idx").on(table.userId, table.createdAt),
    index("rate_limit_events_kind_created_idx").on(table.kind, table.createdAt),
    index("rate_limit_events_created_idx").on(table.createdAt),
  ],
);

export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey(),
  businessId: uuid("business_id").notNull().references(() => businesses.id),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  contentType: text("content_type").notNull(),
  data: text("data").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
}, (table) => [index("attachments_conversation_idx").on(table.conversationId), index("attachments_user_created_idx").on(table.userId, table.createdAt)]).enableRLS();

export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    name: text("name").notNull(),
    brand: text("brand").notNull().default("My Business"),
    campaignType: text("campaign_type").notNull().default("outreach"),
    status: text("status").notNull().default("draft"),
    bookingUrl: text("booking_url"),
    offerExpiresAt: timestamp("offer_expires_at", { withTimezone: true, mode: "date" }),
    timezone: text("timezone").notNull().default("UTC"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
    complianceConfirmedBy: text("compliance_confirmed_by"),
    complianceConfirmedAt: timestamp("compliance_confirmed_at", { withTimezone: true, mode: "date" }),
    testSendStatus: text("test_send_status"),
    testSendAt: timestamp("test_send_at", { withTimezone: true, mode: "date" }),
    testSendTo: text("test_send_to"),
    testSendSid: text("test_send_sid"),
    sendingStartedAt: timestamp("sending_started_at", { withTimezone: true, mode: "date" }),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
    manifestHash: text("manifest_hash"),
    manifestFrozenAt: timestamp("manifest_frozen_at", { withTimezone: true, mode: "date" }),
    importChecksum: text("import_checksum"),
    importFilename: text("import_filename"),
    sourceRowCount: integer("source_row_count").notNull().default(0),
  },
  (table) => [
    index("campaigns_status_idx").on(table.status),
    index("campaigns_business_created_idx").on(table.businessId, table.createdAt),
    index("campaigns_created_at_idx").on(table.createdAt),
  ],
);

export const campaignImports = pgTable(
  "campaign_imports",
  {
    id: uuid("id").primaryKey(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    checksum: text("checksum").notNull(),
    filename: text("filename"),
    rowCount: integer("row_count").notNull().default(0),
    acceptedCount: integer("accepted_count").notNull().default(0),
    reviewCount: integer("review_count").notNull().default(0),
    excludedCount: integer("excluded_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    suppressedCount: integer("suppressed_count").notNull().default(0),
    invalidCount: integer("invalid_count").notNull().default(0),
    issues: jsonb("issues").$type<Array<{ line: number; phone: string; error: string }>>(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    index("campaign_imports_campaign_idx").on(table.campaignId),
    uniqueIndex("campaign_imports_campaign_checksum_uidx").on(table.campaignId, table.checksum),
  ],
);

export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    id: uuid("id").primaryKey(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    source: text("source").notNull().default("csv_import"),
    sourceCustomerId: text("source_customer_id"),
    originalFirstName: text("original_first_name"),
    renderedFirstName: text("rendered_first_name"),
    originalPhone: text("original_phone"),
    phoneE164: text("phone_e164").notNull(),
    lastVisitAt: timestamp("last_visit_at", { withTimezone: true, mode: "date" }),
    cohort: text("cohort").notNull(),
    templateKey: text("template_key").notNull(),
    consentBasis: text("consent_basis"),
    consentReferenceAt: timestamp("consent_reference_at", { withTimezone: true, mode: "date" }),
    eligibility: text("eligibility").notNull().default("review"),
    reviewReason: text("review_reason"),
    reviewNote: text("review_note"),
    renderedBody: text("rendered_body"),
    renderedBodyHash: text("rendered_body_hash"),
    sendStatus: text("send_status").notNull().default("pending"),
    twilioSid: text("twilio_sid"),
    twilioErrorCode: text("twilio_error_code"),
    twilioErrorDetail: text("twilio_error_detail"),
    sendAttemptId: text("send_attempt_id"),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
    failedAt: timestamp("failed_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("campaign_recipients_campaign_phone_uidx").on(table.campaignId, table.phoneE164),
    uniqueIndex("campaign_recipients_twilio_sid_uidx").on(table.twilioSid),
    index("campaign_recipients_campaign_status_idx").on(table.campaignId, table.sendStatus),
    index("campaign_recipients_campaign_eligibility_idx").on(table.campaignId, table.eligibility),
    index("campaign_recipients_phone_idx").on(table.phoneE164),
  ],
);

export const smsSuppressions = pgTable(
  "sms_suppressions",
  {
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    phoneE164: text("phone_e164").notNull(),
    suppressed: boolean("suppressed").notNull().default(true),
    reason: text("reason"),
    source: text("source"),
    twilioSid: text("twilio_sid"),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.businessId, table.phoneE164] })],
);

export const suppressionEvents = pgTable(
  "suppression_events",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    phoneE164: text("phone_e164").notNull(),
    event: text("event").notNull(),
    reason: text("reason"),
    source: text("source"),
    twilioSid: text("twilio_sid"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    index("suppression_events_phone_idx").on(table.phoneE164),
    index("suppression_events_created_idx").on(table.createdAt),
  ],
);

export const installationState = pgTable("installation_state", {
  id: integer("id").primaryKey(),
  initializedAt: timestamp("initialized_at", { withTimezone: true, mode: "date" }),
  initializedByUserId: text("initialized_by_user_id"),
  noticeVersion: text("notice_version"),
  onboardingStep: text("onboarding_step"),
  onboardingState: jsonb("onboarding_state").$type<Record<string, unknown> | null>(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const installationTelecomConfig = pgTable("installation_telecom_config", {
  id: integer("id").primaryKey(),
  accountSid: text("account_sid"),
  accountFriendlyName: text("account_friendly_name"),
  accountType: text("account_type"),
  accountStatus: text("account_status"),
  encryptedAuthToken: text("encrypted_auth_token"),
  apiKeySid: text("api_key_sid"),
  encryptedApiKeySecret: text("encrypted_api_key_secret"),
  voiceApiKeySid: text("voice_api_key_sid"),
  encryptedVoiceApiKeySecret: text("encrypted_voice_api_key_secret"),
  voiceTwimlAppSid: text("voice_twiml_app_sid"),
  voicePreflightTwimlAppSid: text("voice_preflight_twiml_app_sid"),
  messagingServiceSid: text("messaging_service_sid"),
  liveSendEnabled: boolean("live_send_enabled").notNull().default(false),
  voiceEnabled: boolean("voice_enabled").notNull().default(false),
  allowNewOutbound: boolean("allow_new_outbound").notNull().default(false),
  allowLiveSmsCampaigns: boolean("allow_live_sms_campaigns").notNull().default(false),
  managedResources: jsonb("managed_resources").$type<Record<string, unknown> | null>(),
  keyVersion: integer("key_version").notNull().default(1),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true, mode: "date" }),
  lastVerificationResult: jsonb("last_verification_result").$type<Record<string, unknown> | null>(),
  updatedByUserId: text("updated_by_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const telecomProvisioningSnapshots = pgTable(
  "telecom_provisioning_snapshots",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id, { onDelete: "cascade" }),
    businessPhoneNumberId: uuid("business_phone_number_id").references(() => businessPhoneNumbers.id, { onDelete: "set null" }),
    phoneE164: text("phone_e164").notNull(),
    twilioPhoneNumberSid: text("twilio_phone_number_sid").notNull(),
    accountSid: text("account_sid").notNull(),
    planHash: text("plan_hash").notNull(),
    status: text("status").notNull().default("planned"),
    requestedCapabilities: jsonb("requested_capabilities").$type<Record<string, unknown>>().notNull(),
    previousRouting: jsonb("previous_routing").$type<Record<string, unknown>>().notNull(),
    appliedRouting: jsonb("applied_routing").$type<Record<string, unknown> | null>(),
    createdResources: jsonb("created_resources").$type<Record<string, unknown> | null>(),
    stepsLog: jsonb("steps_log").$type<Array<{ step: string; status: string; detail: string; at: string }>>().notNull(),
    errorSummary: text("error_summary"),
    actorUserId: text("actor_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    index("telecom_snapshots_business_created_idx").on(table.businessId, table.createdAt.desc()),
    index("telecom_snapshots_phone_status_idx").on(table.twilioPhoneNumberSid, table.status),
  ],
);

export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerName: text("worker_name").primaryKey(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }).notNull(),
  lastProcessed: integer("last_processed").notNull().default(0),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const conversationNotes = pgTable(
  "conversation_notes",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id").notNull(),
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    mentions: jsonb("mentions").$type<string[]>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("conversation_notes_conversation_idx").on(table.conversationId, table.createdAt)],
);

export const savedReplies = pgTable(
  "saved_replies",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id),
    userId: text("user_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("saved_replies_business_idx").on(table.businessId, table.createdAt)],
);

export const scheduledMessages = pgTable(
  "scheduled_messages",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id").notNull(),
    createdByName: text("created_by_name").notNull(),
    body: text("body").notNull(),
    attachmentIds: jsonb("attachment_ids").$type<string[]>(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true, mode: "date" }).notNull(),
    status: text("status").notNull().default("pending"),
    clientRequestId: text("client_request_id").notNull(),
    messageId: uuid("message_id"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    cancelledByUserId: text("cancelled_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    accountSid: text("account_sid"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("scheduled_messages_client_request_uidx").on(table.clientRequestId),
    index("scheduled_messages_due_idx").on(table.status, table.scheduledFor),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id),
    phoneE164: text("phone_e164").notNull(),
    displayName: text("display_name"),
    email: text("email"),
    company: text("company"),
    tags: jsonb("tags").$type<string[]>(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("contacts_business_phone_uidx").on(table.businessId, table.phoneE164),
    index("contacts_business_name_idx").on(table.businessId, table.displayName),
  ],
);

export const voicemails = pgTable(
  "voicemails",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id").notNull().references(() => businesses.id),
    businessPhoneNumberId: uuid("business_phone_number_id").references(() => businessPhoneNumbers.id),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    fromE164: text("from_e164").notNull(),
    toE164: text("to_e164"),
    twilioCallSid: text("twilio_call_sid"),
    recordingSid: text("recording_sid"),
    durationSeconds: integer("duration_seconds"),
    status: text("status").notNull().default("new"),
    listenedAt: timestamp("listened_at", { withTimezone: true, mode: "date" }),
    listenedByUserId: text("listened_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    uniqueIndex("voicemails_recording_sid_uidx").on(table.recordingSid),
    index("voicemails_business_created_idx").on(table.businessId, table.createdAt.desc()),
  ],
);

export const authUsers = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  twoFactorEnabled: boolean("two_factor_enabled").default(false),
});

export const authSessions = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const authAccounts = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true, mode: "date" }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true, mode: "date" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const authVerifications = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const authPasskeys = pgTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }),
    aaguid: text("aaguid"),
  },
  (table) => [
    index("passkey_user_id_idx").on(table.userId),
    index("passkey_credential_id_idx").on(table.credentialID),
  ],
);

export const authTwoFactors = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("two_factor_secret_idx").on(table.secret),
    index("two_factor_user_id_idx").on(table.userId),
  ],
);

/** Better Auth model-name → table mapping consumed by the Drizzle adapter. */
export const authSchema = {
  user: authUsers,
  session: authSessions,
  account: authAccounts,
  verification: authVerifications,
  passkey: authPasskeys,
  twoFactor: authTwoFactors,
};

export const schema = {
  businesses,
  businessMemberships,
  businessMembershipInvites,
  businessPhoneNumbers,
  operatorVoiceProfiles,
  userWorkspacePreferences,
  attachments,
  conversations,
  messages,
  calls,
  conversationReads,
  pushSubscriptions,
  sendRequests,
  auditEvents,
  rateLimitEvents,
  campaigns,
  campaignImports,
  campaignRecipients,
  smsSuppressions,
  suppressionEvents,
  installationState,
  installationTelecomConfig,
  telecomProvisioningSnapshots,
  workerHeartbeats,
  conversationNotes,
  savedReplies,
  scheduledMessages,
  contacts,
  voicemails,
  authUsers,
  authSessions,
  authAccounts,
  authVerifications,
  authPasskeys,
  authTwoFactors,
};

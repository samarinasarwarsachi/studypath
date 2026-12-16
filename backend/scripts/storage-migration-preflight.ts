import type { PoolClient } from 'pg';

const LEGACY_STORAGE_MIGRATIONS = [
  '20261127_files_size_limit_50mb.sql',
  '20261128_secure_tus_uploads.sql',
  '20261128_storage_cleanup_queue.sql',
] as const;

const PHASE_FOUR_TABLES = [
  'storage_quota_config',
  'storage_quotas',
  'storage_account_deletion',
  'storage_object_lifecycle',
  'storage_provider_operations',
  'storage_provider_operation_attempts',
  'storage_usage_movements',
  'storage_reconciliation_receipts',
  'storage_deletion_outbox',
  'storage_orphan_cleanup',
  'storage_account_normal_deletion_objects',
  'storage_account_orphan_objects',
] as const;

const TABLES_BY_MIGRATION: Record<string, readonly string[]> = {
  '006_phase4_storage_lifecycle.sql': PHASE_FOUR_TABLES,
  '011_backblaze_b2_multipart_storage.sql': ['storage_upload_sessions', 'storage_scan_jobs'],
  '012_multipart_session_parts_and_cleanup.sql': ['storage_upload_parts'],
};

type RelationRow = {
  schema_name: string;
  relation_name: string;
  relation_kind: string;
};

type ColumnRow = {
  table_schema: string;
  table_name: string;
  column_name: string;
  ordinal_position: number;
  data_type: string;
  udt_name: string;
  column_default: string | null;
  is_identity: string;
};

type ConstraintRow = {
  table_name: string;
  constraint_name: string;
  definition: string;
  constraint_type: string;
};

type IndexRow = {
  table_name: string;
  index_name: string;
  definition: string;
  is_unique: boolean;
  is_primary: boolean;
};

function relationKey(schema: string, name: string): string {
  return `${schema}.${name}`;
}

export async function getStorageMigrationPreflightIssues(
  client: PoolClient,
  pendingMigrations: string[],
  recordedMigrations: Set<string>,
): Promise<string[]> {
  const isStorageMigration = (migration: string) => (
    /^00[6-9]_|^01[0-9]_|^202612/.test(migration)
  );
  if (!pendingMigrations.some(isStorageMigration)) return [];

  const issues: string[] = [];
  const relationsResult = await client.query<RelationRow>(`
    SELECT namespace.nspname AS schema_name,
           relation.relname AS relation_name,
           relation.relkind AS relation_kind
      FROM pg_class AS relation
      JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
     WHERE namespace.nspname IN ('public', 'storage')
       AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
  `);
  const relations = new Map(
    relationsResult.rows.map(row => [
      relationKey(row.schema_name, row.relation_name),
      row.relation_kind,
    ]),
  );
  const columnsResult = await client.query<ColumnRow>(`
    SELECT table_schema, table_name, column_name, ordinal_position, data_type,
           udt_name, column_default, is_identity
      FROM information_schema.columns
     WHERE table_schema IN ('public', 'storage')
  `);
  const columns = new Map<string, ColumnRow[]>();
  for (const column of columnsResult.rows) {
    const key = relationKey(column.table_schema, column.table_name);
    const rows = columns.get(key) ?? [];
    rows.push(column);
    columns.set(key, rows);
  }
  for (const rows of columns.values()) {
    rows.sort((left, right) => left.ordinal_position - right.ordinal_position);
  }

  const hasRelation = (schema: string, name: string) => relations.has(relationKey(schema, name));
  const requireColumns = (schema: string, table: string, required: string[]) => {
    const key = relationKey(schema, table);
    if (!hasRelation(schema, table)) {
      issues.push(`Required relation ${key} is missing.`);
      return;
    }
    const present = new Set((columns.get(key) ?? []).map(column => column.column_name));
    const missing = required.filter(column => !present.has(column));
    if (missing.length) issues.push(`${key} is missing required columns: ${missing.join(', ')}.`);
  };
  const requireColumnTypes = (
    schema: string,
    table: string,
    required: readonly (readonly [string, string])[],
  ) => {
    const key = relationKey(schema, table);
    if (!hasRelation(schema, table)) {
      issues.push(`Required relation ${key} is missing.`);
      return;
    }
    const present = new Map(
      (columns.get(key) ?? []).map(column => [column.column_name, column.udt_name]),
    );
    for (const [column, expectedUdt] of required) {
      const actualUdt = present.get(column);
      if (!actualUdt) {
        issues.push(`${key}.${column} is missing.`);
      } else if (actualUdt !== expectedUdt) {
        issues.push(`${key}.${column} has UDT ${actualUdt}; expected ${expectedUdt}.`);
      }
    }
  };

  requireColumns('public', 'users', [
    'id', 'username', 'email', 'role', 'full_name', 'is_verified',
  ]);

  const migration019Pending = pendingMigrations.includes(
    '019_global_file_deduplication.sql',
  );
  const migration019Preflight = migration019Pending
    && !pendingMigrations.includes('006_phase4_storage_lifecycle.sql')
    && !pendingMigrations.includes('011_backblaze_b2_multipart_storage.sql');
  if (migration019Preflight) {
    requireColumnTypes('public', 'files', [
      ['id', 'int8'],
      ['owner_id', 'uuid'],
      ['original_name', 'text'],
      ['storage_key', 'text'],
      ['mime_type', 'text'],
      ['size_bytes', 'int8'],
      ['sha256', 'bpchar'],
      ['status', 'file_status'],
      ['storage_provider', 'text'],
      ['provider_object_id', 'text'],
      ['upload_session_id', 'uuid'],
      ['verified_at', 'timestamptz'],
      ['deleted_at', 'timestamptz'],
    ]);
    requireColumnTypes('public', 'users', [['id', 'uuid']]);
    requireColumnTypes('public', 'storage_usage_movements', [
      ['id', 'int8'],
      ['source_type', 'text'],
      ['source_id', 'text'],
      ['owner_id', 'uuid'],
      ['delta_bytes', 'int8'],
    ]);
    requireColumnTypes('public', 'storage_quotas', [
      ['user_id', 'uuid'],
      ['quota_bytes', 'int8'],
      ['used_bytes', 'int8'],
      ['grandfathered_over_quota', 'bool'],
      ['updated_at', 'timestamptz'],
    ]);
    requireColumnTypes('public', 'storage_upload_intents', [
      ['id', 'uuid'],
      ['owner_id', 'uuid'],
      ['storage_key', 'text'],
      ['file_id', 'int8'],
      ['expected_size_bytes', 'int8'],
      ['verified_size_bytes', 'int8'],
      ['status', 'text'],
      ['sha256', 'bpchar'],
      ['updated_at', 'timestamptz'],
    ]);
    requireColumnTypes('public', 'storage_upload_sessions', [
      ['id', 'uuid'],
      ['user_id', 'uuid'],
      ['file_id', 'int8'],
      ['expected_size_bytes', 'int8'],
      ['expected_sha256', 'bpchar'],
      ['object_key', 'text'],
      ['state', 'text'],
      ['completed_at', 'timestamptz'],
      ['updated_at', 'timestamptz'],
    ]);
    requireColumnTypes('public', 'storage_deletion_outbox', [
      ['id', 'int8'],
      ['file_id', 'int8'],
      ['owner_id', 'uuid'],
      ['provider', 'text'],
      ['object_key', 'text'],
      ['size_bytes', 'int8'],
      ['state', 'text'],
      ['next_attempt_at', 'timestamptz'],
      ['updated_at', 'timestamptz'],
    ]);
    requireColumnTypes('public', 'storage_cleanup_queue', [
      ['storage_key', 'text'],
      ['file_id', 'int8'],
      ['provider', 'text'],
    ]);
    requireColumnTypes('public', 'storage_scan_jobs', [
      ['file_id', 'int8'],
      ['expected_sha256', 'bpchar'],
    ]);
    requireColumnTypes('public', 'user_resources', [
      ['file_id', 'int8'],
      ['user_id', 'uuid'],
      ['resource_id', 'int8'],
    ]);
    requireColumnTypes('public', 'notes', [
      ['id', 'int8'],
      ['file_id', 'int8'],
      ['collection_id', 'int8'],
    ]);
    requireColumnTypes('public', 'note_collections', [
      ['id', 'int8'],
      ['user_id', 'uuid'],
    ]);
    requireColumnTypes('public', 'messages', [
      ['id', 'int8'],
      ['file_id', 'int8'],
      ['sender_id', 'uuid'],
      ['conversation_id', 'int8'],
      ['is_removed', 'bool'],
    ]);
    requireColumnTypes('public', 'conversations', [
      ['id', 'int8'],
      ['user_low_id', 'uuid'],
      ['user_high_id', 'uuid'],
    ]);
    requireColumnTypes('public', 'questions', [
      ['id', 'int8'],
      ['attachment_file_id', 'int8'],
      ['author_id', 'uuid'],
    ]);
    requireColumnTypes('public', 'user_profiles', [
      ['user_id', 'uuid'],
      ['avatar_file_id', 'int8'],
    ]);
    requireColumnTypes('public', 'resource_requests', [
      ['id', 'int8'],
      ['requester_id', 'uuid'],
      ['owner_id', 'uuid'],
      ['delivered_message_id', 'int8'],
    ]);
  }
  requireColumns('public', 'files', [
    'id', 'owner_id', 'original_name', 'storage_key', 'mime_type', 'size_bytes',
    'sha256', 'status', 'created_at', 'deleted_at',
  ]);

  const viewMigrationPending = pendingMigrations.includes('20261204_refresh_storage_orphan_view.sql');
  if (viewMigrationPending) {
    if (viewMigrationPending) {
      requireColumns('public', 'messages', ['file_id']);
      requireColumns('public', 'notes', ['file_id']);
      requireColumns('public', 'questions', ['attachment_file_id']);
      requireColumns('public', 'user_resources', ['file_id']);
      requireColumns('public', 'user_profiles', ['avatar_file_id']);

      const viewKey = relationKey('public', 'v_orphan_files');
      if (hasRelation('public', 'v_orphan_files')) {
        if (relations.get(viewKey) !== 'v') {
          issues.push('public.v_orphan_files exists but is not a view.');
        } else {
          const viewColumns = columns.get(viewKey) ?? [];
          const expectedPrefix = [
            'id', 'owner_id', 'original_name', 'storage_key', 'mime_type',
            'size_bytes', 'sha256', 'status', 'created_at', 'deleted_at',
          ];
          if (viewColumns.length < expectedPrefix.length
            || expectedPrefix.some((name, index) => viewColumns[index]?.column_name !== name)) {
            issues.push('public.v_orphan_files has an incompatible output-column prefix for replacement.');
          } else {
            const fileColumns = columns.get(relationKey('public', 'files')) ?? [];
            for (let index = 0; index < expectedPrefix.length; index += 1) {
              const viewColumn = viewColumns[index];
              const fileColumn = fileColumns[index];
              if (!fileColumn
                || viewColumn.data_type !== fileColumn.data_type
                || viewColumn.udt_name !== fileColumn.udt_name) {
                issues.push('public.v_orphan_files output types no longer match the leading public.files columns.');
                break;
              }
            }
          }
        }
      }
    }
  }
  if (migration019Preflight) {
    if (hasRelation('public', 'storage_usage_movements')) {
              const invalidSourceTypes = await client.query<{ invalid_count: number }>(`
                SELECT count(*)::int AS invalid_count
                  FROM public.storage_usage_movements
                 WHERE source_type NOT IN (
                   'upload','deletion','reconciliation','account_cleanup','deduplication'
                 )
              `);
              if (invalidSourceTypes.rows[0]?.invalid_count) {
                issues.push('public.storage_usage_movements contains source_type values incompatible with migration 019.');
              }
            }

            if (
              hasRelation('public', 'files')
              && hasRelation('public', 'storage_usage_movements')
              && hasRelation('public', 'storage_quotas')
            ) {
              const quotaResult = await client.query<{
                conflicting_movement_count: number;
                missing_quota_owner_count: number;
                negative_quota_result_owner_count: number;
              }>(`
                WITH duplicate_map AS (
                  WITH normalized AS (
                    SELECT id,
                           lower(trim(sha256::text)) AS normalized_sha,
                           size_bytes
                      FROM public.files
                     WHERE sha256 IS NOT NULL
                       AND trim(sha256::text) ~* '^[0-9a-f]{64}$'
                       AND status = 'ready'
                       AND deleted_at IS NULL
                  ),
                  ranked AS (
                    SELECT id,
                           normalized_sha,
                           size_bytes,
                           first_value(id) OVER (
                             PARTITION BY normalized_sha, size_bytes
                             ORDER BY id
                           ) AS canonical_id
                      FROM normalized
                  )
                  SELECT id AS duplicate_id, canonical_id
                    FROM ranked
                   WHERE id <> canonical_id
                ),
                movement_state AS (
                  SELECT d.id AS duplicate_id,
                         d.owner_id,
                         d.size_bytes,
                         m.source_id AS existing_source,
                         m.owner_id AS existing_owner,
                         m.delta_bytes AS existing_delta,
                         q.user_id AS quota_user,
                         q.used_bytes
                    FROM duplicate_map AS dm
                    JOIN public.files AS d ON d.id = dm.duplicate_id
                    LEFT JOIN public.storage_usage_movements AS m
                      ON m.source_type = 'deduplication'
                     AND m.source_id = 'migration-019:' || dm.duplicate_id::text
                    LEFT JOIN public.storage_quotas AS q
                      ON q.user_id = d.owner_id
                ),
                pending_deductions AS (
                  SELECT owner_id,
                         sum(size_bytes) AS pending_deduction_bytes
                    FROM movement_state
                   WHERE existing_source IS NULL
                     AND owner_id IS NOT NULL
                   GROUP BY owner_id
                ),
                pending_with_quota AS (
                  SELECT p.owner_id,
                         p.pending_deduction_bytes,
                         q.user_id AS quota_user,
                         q.used_bytes
                    FROM pending_deductions AS p
                    LEFT JOIN public.storage_quotas AS q
                      ON q.user_id = p.owner_id
                )
                SELECT
                  (
                    SELECT count(*)::int
                      FROM movement_state
                     WHERE existing_source IS NOT NULL
                       AND (
                         existing_owner IS DISTINCT FROM owner_id
                         OR existing_delta IS DISTINCT FROM -size_bytes
                       )
                  ) AS conflicting_movement_count,
                  (
                    SELECT count(*)::int
                      FROM pending_with_quota
                     WHERE quota_user IS NULL
                  ) AS missing_quota_owner_count,
                  (
                    SELECT count(*)::int
                      FROM pending_with_quota
                     WHERE used_bytes IS NOT NULL
                       AND used_bytes < pending_deduction_bytes
                  ) AS negative_quota_result_owner_count
              `);
              const quota = quotaResult.rows[0];
              if (quota?.conflicting_movement_count) {
                issues.push('Migration 019 has conflicting deduplication quota movements.');
              }
              if (quota?.missing_quota_owner_count) {
                issues.push('Migration 019 has pending deduplication owners without storage quota rows.');
              }
              if (quota?.negative_quota_result_owner_count) {
                issues.push('Migration 019 aggregate deductions would make storage usage negative.');
              }
            }

            if (
              hasRelation('public', 'resource_requests')
              && hasRelation('public', 'messages')
              && hasRelation('public', 'file_references')
            ) {
              const resourceRequestResult = await client.query<{ duplicate_identity_count: number }>(`
                WITH candidate AS (
                  SELECT rr.id AS request_id,
                         m.file_id,
                         rr.requester_id AS user_id,
                         rr.requester_id,
                         rr.owner_id
                    FROM public.resource_requests AS rr
                    JOIN public.messages AS m
                      ON m.id = rr.delivered_message_id
                   WHERE m.file_id IS NOT NULL

                  UNION

                  SELECT rr.id AS request_id,
                         m.file_id,
                         rr.owner_id AS user_id,
                         rr.requester_id,
                         rr.owner_id
                    FROM public.resource_requests AS rr
                    JOIN public.messages AS m
                      ON m.id = rr.delivered_message_id
                   WHERE m.file_id IS NOT NULL
                ),
                candidate_without_existing_ref AS (
                  SELECT c.*
                    FROM candidate AS c
                   WHERE NOT EXISTS (
                     SELECT 1
                       FROM public.file_references AS r
                      WHERE r.file_id = c.file_id
                        AND r.user_id = c.user_id
                        AND r.reference_kind = 'resource_request'
                        AND r.source_id IS NOT DISTINCT FROM c.request_id::text
                   )
                ),
                duplicate_identity AS (
                  SELECT file_id,
                         user_id,
                         request_id::text AS source_id,
                         count(*) AS row_count
                    FROM candidate_without_existing_ref
                   GROUP BY file_id, user_id, request_id
                  HAVING count(*) > 1
                )
                SELECT count(*)::int AS duplicate_identity_count
                  FROM duplicate_identity
              `);
              if (resourceRequestResult.rows[0]?.duplicate_identity_count) {
                issues.push('Migration 019 resource-request candidates would create duplicate file-reference identities.');
              }
            }

            const orphanRelations = [
              'files',
              'file_references',
              'user_resources',
              'notes',
              'note_collections',
              'messages',
              'conversations',
              'questions',
              'user_profiles',
              'resource_requests',
              'storage_upload_intents',
              'storage_upload_sessions',
              'storage_scan_jobs',
            ];
            if (orphanRelations.every(table => hasRelation('public', table))) {
              const orphanResult = await client.query<{
                source_name: string;
                orphan_count: number;
              }>(`
                SELECT 'files.owner_id' AS source_name, count(*)::int AS orphan_count
                  FROM public.files AS f
                  LEFT JOIN public.users AS u ON u.id = f.owner_id
                 WHERE f.owner_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'file_references.user_id', count(*)::int
                  FROM public.file_references AS r
                  LEFT JOIN public.users AS u ON u.id = r.user_id
                 WHERE r.user_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'file_references.file_id', count(*)::int
                  FROM public.file_references AS r
                  LEFT JOIN public.files AS f ON f.id = r.file_id
                 WHERE r.file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'user_resources.user_id', count(*)::int
                  FROM public.user_resources AS a
                  LEFT JOIN public.users AS u ON u.id = a.user_id
                 WHERE a.user_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'user_resources.file_id', count(*)::int
                  FROM public.user_resources AS a
                  LEFT JOIN public.files AS f ON f.id = a.file_id
                 WHERE a.file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'notes.collection_id', count(*)::int
                  FROM public.notes AS a
                  LEFT JOIN public.note_collections AS c ON c.id = a.collection_id
                 WHERE a.collection_id IS NOT NULL AND c.id IS NULL
                UNION ALL
                SELECT 'notes.file_id', count(*)::int
                  FROM public.notes AS a
                  LEFT JOIN public.files AS f ON f.id = a.file_id
                 WHERE a.file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'note_collections.user_id', count(*)::int
                  FROM public.note_collections AS c
                  LEFT JOIN public.users AS u ON u.id = c.user_id
                 WHERE c.user_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'messages.sender_id', count(*)::int
                  FROM public.messages AS m
                  LEFT JOIN public.users AS u ON u.id = m.sender_id
                 WHERE m.sender_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'messages.conversation_id', count(*)::int
                  FROM public.messages AS m
                  LEFT JOIN public.conversations AS c ON c.id = m.conversation_id
                 WHERE m.conversation_id IS NOT NULL AND c.id IS NULL
                UNION ALL
                SELECT 'messages.file_id', count(*)::int
                  FROM public.messages AS m
                  LEFT JOIN public.files AS f ON f.id = m.file_id
                 WHERE m.file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'conversations.user_low_id', count(*)::int
                  FROM public.conversations AS c
                  LEFT JOIN public.users AS u ON u.id = c.user_low_id
                 WHERE c.user_low_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'conversations.user_high_id', count(*)::int
                  FROM public.conversations AS c
                  LEFT JOIN public.users AS u ON u.id = c.user_high_id
                 WHERE c.user_high_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'questions.author_id', count(*)::int
                  FROM public.questions AS q
                  LEFT JOIN public.users AS u ON u.id = q.author_id
                 WHERE q.author_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'questions.attachment_file_id', count(*)::int
                  FROM public.questions AS q
                  LEFT JOIN public.files AS f ON f.id = q.attachment_file_id
                 WHERE q.attachment_file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'user_profiles.user_id', count(*)::int
                  FROM public.user_profiles AS p
                  LEFT JOIN public.users AS u ON u.id = p.user_id
                 WHERE p.user_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'user_profiles.avatar_file_id', count(*)::int
                  FROM public.user_profiles AS p
                  LEFT JOIN public.files AS f ON f.id = p.avatar_file_id
                 WHERE p.avatar_file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'resource_requests.requester_id', count(*)::int
                  FROM public.resource_requests AS rr
                  LEFT JOIN public.users AS u ON u.id = rr.requester_id
                 WHERE rr.requester_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'resource_requests.owner_id', count(*)::int
                  FROM public.resource_requests AS rr
                  LEFT JOIN public.users AS u ON u.id = rr.owner_id
                 WHERE rr.owner_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'resource_requests.delivered_message_id', count(*)::int
                  FROM public.resource_requests AS rr
                  LEFT JOIN public.messages AS m ON m.id = rr.delivered_message_id
                 WHERE rr.delivered_message_id IS NOT NULL AND m.id IS NULL
                UNION ALL
                SELECT 'storage_upload_intents.owner_id', count(*)::int
                  FROM public.storage_upload_intents AS i
                  LEFT JOIN public.users AS u ON u.id = i.owner_id
                 WHERE i.owner_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'storage_upload_intents.file_id', count(*)::int
                  FROM public.storage_upload_intents AS i
                  LEFT JOIN public.files AS f ON f.id = i.file_id
                 WHERE i.file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'storage_upload_sessions.user_id', count(*)::int
                  FROM public.storage_upload_sessions AS s
                  LEFT JOIN public.users AS u ON u.id = s.user_id
                 WHERE s.user_id IS NOT NULL AND u.id IS NULL
                UNION ALL
                SELECT 'storage_upload_sessions.file_id', count(*)::int
                  FROM public.storage_upload_sessions AS s
                  LEFT JOIN public.files AS f ON f.id = s.file_id
                 WHERE s.file_id IS NOT NULL AND f.id IS NULL
                UNION ALL
                SELECT 'storage_scan_jobs.file_id', count(*)::int
                  FROM public.storage_scan_jobs AS s
                  LEFT JOIN public.files AS f ON f.id = s.file_id
                 WHERE s.file_id IS NOT NULL AND f.id IS NULL
              `);
              const orphanNames = orphanResult.rows
                .filter(row => row.orphan_count > 0)
                .map(row => row.source_name);
              if (orphanNames.length) {
                issues.push(`Migration 019 has orphaned foreign-key values: ${orphanNames.join(', ')}.`);
              }
            }
          }

  const userRole = await client.query<{ enumlabel: string }>(`
    SELECT label.enumlabel
      FROM pg_enum AS label
      JOIN pg_type AS type ON type.oid = label.enumtypid
      JOIN pg_namespace AS namespace ON namespace.oid = type.typnamespace
     WHERE namespace.nspname = 'public'
       AND type.typname = 'user_role'
  `);
  const userRoleLabels = new Set(userRole.rows.map(row => row.enumlabel));
  if (!userRoleLabels.has('student') || !userRoleLabels.has('admin')) {
    issues.push('public.user_role must exist and include student and admin labels.');
  }

  const recorded = new Set(recordedMigrations);
  const legacyTablesPresent = hasRelation('public', 'storage_upload_intents')
    || hasRelation('public', 'storage_cleanup_queue');
  if (legacyTablesPresent) {
    if (!hasRelation('public', 'storage_upload_intents')
      || !hasRelation('public', 'storage_cleanup_queue')) {
      issues.push('Legacy storage baseline is partial: storage_upload_intents and storage_cleanup_queue must both exist.');
    } else {
      requireColumns('public', 'storage_upload_intents', [
        'id', 'owner_id', 'storage_key', 'original_name', 'mime_type',
        'expected_size_bytes', 'reserved_bytes', 'status', 'expires_at', 'file_id',
        'created_at', 'updated_at', 'finalized_at', 'staging_cleanup_at', 'cleanup_queued_at',
      ]);
      requireColumns('public', 'storage_cleanup_queue', [
        'storage_key', 'file_id', 'intent_id', 'queued_at', 'last_attempt_at',
        'claimed_until', 'claim_token', 'completed_at', 'attempts',
      ]);

      for (const migration of LEGACY_STORAGE_MIGRATIONS) {
        if (!recorded.has(migration)) {
          issues.push(`Legacy storage objects exist but ${migration} is not recorded.`);
        }
      }
    }
  } else if (LEGACY_STORAGE_MIGRATIONS.some(migration => recorded.has(migration))) {
    issues.push('Legacy storage migration records exist, but their upload-intent/cleanup tables are missing.');
  }

  const constraintsResult = await client.query<ConstraintRow>(`
    SELECT relation.relname AS table_name,
           constraint_row.conname AS constraint_name,
           pg_get_constraintdef(constraint_row.oid) AS definition,
           constraint_row.contype AS constraint_type
      FROM pg_constraint AS constraint_row
      JOIN pg_class AS relation ON relation.oid = constraint_row.conrelid
      JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
     WHERE namespace.nspname = 'public'
  `);
  const constraints = new Map(
    constraintsResult.rows.map(row => [`${row.table_name}.${row.constraint_name}`, row]),
  );

  if (migration019Preflight) {
    const indexesResult = await client.query<IndexRow>(`
      SELECT relation.relname AS table_name,
             index_relation.relname AS index_name,
             pg_get_indexdef(index_row.indexrelid) AS definition,
             index_row.indisunique AS is_unique,
             index_row.indisprimary AS is_primary
        FROM pg_index AS index_row
        JOIN pg_class AS relation ON relation.oid = index_row.indrelid
        JOIN pg_class AS index_relation ON index_relation.oid = index_row.indexrelid
        JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname = 'public'
    `);
    const requiredIndexes = [
      ['storage_usage_movements', 'source_type, source_id', false],
      ['storage_deletion_outbox', 'provider, object_key', false],
      ['storage_cleanup_queue', 'storage_key', true],
      ['storage_scan_jobs', 'file_id', false],
    ] as const;
    for (const [tableName, columnsName, primaryOnly] of requiredIndexes) {
      const present = indexesResult.rows.some(index =>
        index.table_name === tableName
        && index.is_unique
        && (!primaryOnly || index.is_primary)
        && index.definition.includes(`(${columnsName})`),
      );
      if (!present) {
        issues.push(`public.${tableName} is missing the required unique index for ${columnsName}.`);
      }
    }
  }

  if (migration019Preflight && hasRelation('public', 'file_references')) {
    requireColumnTypes('public', 'file_references', [
      ['id', 'int8'],
      ['file_id', 'int8'],
      ['user_id', 'uuid'],
      ['reference_kind', 'text'],
      ['source_id', 'text'],
      ['created_at', 'timestamptz'],
    ]);
    const fileReferenceColumns = columns.get(relationKey('public', 'file_references')) ?? [];
    const idColumn = fileReferenceColumns.find(column => column.column_name === 'id');
    const createdAtColumn = fileReferenceColumns.find(column => column.column_name === 'created_at');
    if (idColumn
      && (idColumn.data_type !== 'bigint'
        || idColumn.is_identity !== 'YES')) {
      issues.push('public.file_references.id must be a BIGINT identity column.');
    }
    if (createdAtColumn
      && (createdAtColumn.data_type !== 'timestamp with time zone'
        || createdAtColumn.column_default === null)) {
      issues.push('public.file_references.created_at must be TIMESTAMPTZ.');
    }

    const incompatibleReferenceKindCheck = [...constraints.values()].some(row =>
      row.table_name === 'file_references'
      && row.constraint_type === 'c'
      && row.definition.includes('reference_kind')
      && ![
        'upload',
        'dm',
        'library',
        'note',
        'avatar',
        'question',
        'resource_request',
      ].every(value => row.definition.includes(value)),
    );
    if (incompatibleReferenceKindCheck) {
      issues.push('public.file_references has an incompatible reference_kind check constraint.');
    }
  }

  if (legacyTablesPresent) {
  const requiredLegacyChecks = [
    'files.files_size_bytes_check',
    'storage_upload_intents.storage_upload_intents_check',
    'storage_upload_intents.storage_upload_intents_expected_size_bytes_check',
  ] as const;

  for (const key of requiredLegacyChecks) {
    if (!constraints.has(key)) {
      issues.push(`${key} is missing; the legacy storage size constraint must remain present.`);
    }
  }
    const queuePrimaryKey = constraints.get('storage_cleanup_queue.storage_cleanup_queue_pkey');
    if (!queuePrimaryKey?.definition.includes('storage_key')) {
      issues.push('storage_cleanup_queue must retain its legacy storage_key primary key.');
    }
  }

  // Supabase Storage is a legacy provider, not the active upload destination.
// Keep the legacy bucket private, but do not enforce its historical size limit.
if (hasRelation('storage', 'buckets')) {
  requireColumns('storage', 'buckets', ['name', 'public']);

  const bucket = await client.query<{ is_public: boolean | null }>(`
    SELECT public AS is_public
      FROM storage.buckets
     WHERE name = 'studypath-files'
  `);

  if (bucket.rows.length && bucket.rows[0].is_public !== false) {
    issues.push('The legacy studypath-files bucket must remain private.');
  }
}

  for (const [migration, tables] of Object.entries(TABLES_BY_MIGRATION)) {
    const isPending = pendingMigrations.includes(migration);
    const isRecorded = recorded.has(migration);
    for (const table of tables) {
      const exists = hasRelation('public', table);
      if (isPending && exists) {
        issues.push(`public.${table} exists although ${migration} is pending; investigate partial or unrecorded application.`);
      } else if (isRecorded && !exists) {
        issues.push(`public.${table} is missing although ${migration} is recorded.`);
      }
    }
  }

  if (pendingMigrations.includes('006_phase4_storage_lifecycle.sql')) {
    const partialFileColumns = [
      'storage_provider', 'provider_object_id', 'upload_session_id',
      'verified_at', 'deletion_requested_at',
    ].filter(column => (columns.get(relationKey('public', 'files')) ?? [])
      .some(row => row.column_name === column));
    if (partialFileColumns.length) {
      issues.push(`public.files contains unrecorded Phase 4 columns: ${partialFileColumns.join(', ')}.`);
    }

    const knownDroppedFunctions = [
      'reserve_storage_upload',
      'finalize_storage_upload',
      'reconcile_storage_usage',
      'complete_storage_account_deletion',
      'cancel_storage_upload',
      'terminalize_storage_upload',
      'finalize_storage_file_deletion',
      'request_storage_file_deletion',
      'start_storage_account_deletion',
    ];
    const functions = await client.query<{ routine_name: string }>(`
      SELECT routine.proname AS routine_name
        FROM pg_proc AS routine
        JOIN pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname = 'public'
         AND routine.proname = ANY(ARRAY[${knownDroppedFunctions.map(name => `'${name}'`).join(',')}])
    `);
    if (functions.rows.length) {
      issues.push(`Storage lifecycle routines exist before their migration is recorded: ${[...new Set(functions.rows.map(row => row.routine_name))].join(', ')}.`);
    }
  }

  return issues;
}

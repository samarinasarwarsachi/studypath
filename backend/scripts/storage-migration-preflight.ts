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
};

type ConstraintRow = {
  table_name: string;
  constraint_name: string;
  definition: string;
  constraint_type: string;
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
    /^00[6-9]_|^01[0-8]_|^202612/.test(migration)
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
    SELECT table_schema, table_name, column_name, ordinal_position, data_type, udt_name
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

  requireColumns('public', 'users', [
    'id', 'username', 'email', 'role', 'full_name', 'is_verified',
  ]);
  requireColumns('public', 'files', [
    'id', 'owner_id', 'original_name', 'storage_key', 'mime_type', 'size_bytes',
    'sha256', 'status', 'created_at', 'deleted_at',
  ]);

  const viewMigrationPending = pendingMigrations.includes('20261204_refresh_storage_orphan_view.sql');
  if (viewMigrationPending) {
    requireColumns('public', 'messages', ['file_id']);
    requireColumns('public', 'notes', ['file_id']);
    requireColumns('public', 'questions', ['attachment_file_id']);
    requireColumns('public', 'user_resources', ['file_id']);
    requireColumns('public', 'user_profiles', ['avatar_file_id']);
    requireColumns('public', 'note_inline_image_refs', ['file_id']);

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

  if (legacyTablesPresent) {
    const expectedChecks = [
      ['files.files_size_bytes_check', '50000000'],
      ['storage_upload_intents.storage_upload_intents_check', '50000000'],
      ['storage_upload_intents.storage_upload_intents_expected_size_bytes_check', '50000000'],
    ] as const;
    for (const [key, expectedLimit] of expectedChecks) {
      const constraint = constraints.get(key);
      if (!constraint || !constraint.definition.includes(expectedLimit)) {
        issues.push(`${key} is missing or does not match the recorded 50,000,000-byte legacy baseline.`);
      }
    }
    const queuePrimaryKey = constraints.get('storage_cleanup_queue.storage_cleanup_queue_pkey');
    if (!queuePrimaryKey?.definition.includes('storage_key')) {
      issues.push('storage_cleanup_queue must retain its legacy storage_key primary key.');
    }
  }

  if (!hasRelation('storage', 'buckets')) {
    issues.push('storage.buckets is missing; migration 009 requires the Supabase bucket catalog.');
  } else {
    requireColumns('storage', 'buckets', ['name', 'public', 'file_size_limit']);
    const bucket = await client.query<{ is_public: boolean | null; file_size_limit: string | null }>(`
      SELECT public AS is_public, file_size_limit
        FROM storage.buckets
       WHERE name = 'studypath-files'
    `);
    if (!bucket.rows.length) {
      issues.push('The legacy studypath-files bucket is missing.');
    } else {
      if (bucket.rows[0].is_public !== false) {
        issues.push('The legacy studypath-files bucket must remain private.');
      }
      if (Number(bucket.rows[0].file_size_limit) !== 50_000_000) {
        issues.push('The legacy studypath-files bucket must match the recorded 50,000,000-byte baseline before migration.');
      }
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

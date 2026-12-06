BEGIN READ ONLY;

-- Read the definitions installed on this database for comparison with schema.sql.
SELECT conrelid::regclass AS table_name, conname AS constraint_name,
       convalidated AS validated, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'c'
  AND conrelid IN ('public.chain_events'::regclass, 'public.chain_commands'::regclass)
ORDER BY conrelid::regclass::text, conname;

-- Historical rotation logs whose original INSERT projection loses previous-key evidence.
SELECT e.block_number, e.log_index, k.next_block, c.id AS command_id,
       c.payload->>'previousKeyVersion' AS command_previous_version,
       (c.payload->>'previousActivationCommitment') IS NOT NULL AS command_has_previous_commitment,
       octet_length(e.previous_activation_commitment) AS stored_previous_bytes,
       e.previous_activation_key_version AS stored_previous_version,
       e.activation_key_version AS event_version
FROM public.chain_events e
JOIN public.chain_commands c ON c.id = e.chain_command_id
LEFT JOIN public.chain_indexer_checkpoints k
  ON (k.network, k.chain_id, k.contract_address) = (e.network, e.chain_id, e.contract_address)
WHERE e.event_type = 'KEY_ROTATED' AND e.finality_status = 'CONFIRMED'
  AND (c.payload->>'previousKeyVersion' IS NULL OR c.payload->>'previousActivationCommitment' IS NULL)
ORDER BY e.block_number, e.log_index;

-- A common count is insufficient to establish a relationship between rows.
SELECT c.status AS command_status, e.event_type,
       count(*) AS pending_events, count(DISTINCT e.chain_command_id) AS linked_commands
FROM public.chain_events e
JOIN public.chain_commands c ON c.id = e.chain_command_id
WHERE e.finality_status = 'PENDING'
GROUP BY c.status, e.event_type
ORDER BY c.status, e.event_type;

-- Keep raw transactions, payloads and free-form errors out of the report.
WITH command_evidence AS (
    SELECT c.id, c.status, c.command_type, c.receipt_status, c.attempt_count,
           CASE WHEN c.last_error ~ '^[A-Z][A-Z0-9_]{2,79}$' THEN c.last_error
                WHEN c.last_error IS NOT NULL THEN 'OTHER' END AS failure_code,
           c.signed_transaction IS NOT NULL AS has_raw,
           c.transaction_hash IS NOT NULL AS has_hash,
           c.nonce IS NOT NULL AS has_nonce,
           c.submitted_at IS NOT NULL AS has_submission_stamp,
           c.verified_historical_nonce IS NOT NULL AS historical_nonce,
           c.command_type = 'ISSUE_LICENSE' OR (
               basis.confirmation_chain_event_id IS NOT NULL AND
               c.basis_chain_event_id = basis.confirmation_chain_event_id
           ) AS basis_current,
           e.pending_count, e.pending_at_receipt_block
    FROM public.chain_commands c
    LEFT JOIN LATERAL (
        SELECT prior.confirmation_chain_event_id
        FROM public.chain_commands prior
        WHERE prior.license_id = c.license_id AND prior.status = 'CONFIRMED'
          AND prior.license_command_sequence < c.license_command_sequence
        ORDER BY prior.license_command_sequence DESC LIMIT 1
    ) basis ON true
    CROSS JOIN LATERAL (
        SELECT count(*) AS pending_count,
               count(*) FILTER (WHERE event.block_number = c.receipt_block_number
                                  AND event.block_hash = c.receipt_block_hash) AS pending_at_receipt_block
        FROM public.chain_events event
        WHERE event.chain_command_id = c.id AND event.finality_status = 'PENDING'
    ) e
    WHERE c.status IN ('DEAD_LETTER', 'SUBMITTED', 'SUBMITTED_UNKNOWN')
)
SELECT status, command_type, receipt_status, failure_code,
       has_raw, has_hash, has_nonce, has_submission_stamp, historical_nonce, basis_current,
       count(*) AS commands, min(attempt_count) AS min_attempts, max(attempt_count) AS max_attempts,
       sum(pending_count) AS linked_pending_events,
       sum(pending_at_receipt_block) AS linked_pending_at_receipt_block,
       array_agg(id ORDER BY id) AS command_ids
FROM command_evidence
GROUP BY status, command_type, receipt_status, failure_code, has_raw, has_hash, has_nonce,
         has_submission_stamp, historical_nonce, basis_current
ORDER BY status, command_type, receipt_status, failure_code;

ROLLBACK;

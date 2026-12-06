-- Reproduce the historical projectionMismatches predicates for the two incident licenses.
WITH observed AS (
  SELECT l.id, l.public_license_id, l.status, l.activation_key_trust_status,
         l.expires_at, issue.payload->>'expiresAt' AS issue_command_expiry,
         issued.payload->>'expiresAt' AS issue_event_expiry, renewal.payload->>'expiresAt' AS renewal_event_expiry,
         l.activation_key_version, issue.payload->>'keyVersion' AS issue_command_key_version,
         key_event.activation_key_version AS canonical_key_version,
         l.activation_commitment = decode(replace(issue.payload->>'activationCommitment','0x',''),'hex') AS issue_commitment_matches,
         l.activation_commitment = key_event.activation_commitment AS canonical_commitment_matches,
         l.last_applied_chain_event_id, last_event.id AS expected_last_event_id,
         status_event.event_type AS latest_status_event, l.suspended_at, l.revoked_at,
         CASE WHEN status_event.event_type='LICENSE_SUSPENDED' THEN COALESCE(status_event.finalized_at,status_event.observed_at) END AS expected_suspended_at,
         CASE WHEN status_event.event_type='LICENSE_REVOKED' THEN COALESCE(status_event.finalized_at,status_event.observed_at) END AS expected_revoked_at,
         COALESCE((renewal.payload->>'expiresAt')::timestamptz,(issue.payload->>'expiresAt')::timestamptz,l.expires_at) AS old_expected_expiry,
         COALESCE((renewal.payload->>'expiresAt')::timestamptz,(issued.payload->>'expiresAt')::timestamptz,
                  (issue.payload->>'expiresAt')::timestamptz,l.expires_at) AS event_expected_expiry,
         COALESCE(key_event.activation_key_version,(issue.payload->>'keyVersion')::int,l.activation_key_version) AS old_expected_key_version,
         l.activation_commitment IS DISTINCT FROM COALESCE(key_event.activation_commitment,
           decode(replace(issue.payload->>'activationCommitment','0x',''),'hex'),l.activation_commitment) AS old_commitment_mismatch
  FROM licenses l
  JOIN LATERAL (SELECT c.payload FROM chain_commands c WHERE c.license_id=l.id AND c.command_type='ISSUE_LICENSE'
     ORDER BY c.created_at,c.id LIMIT 1) issue ON true
  LEFT JOIN LATERAL (SELECT e.event_type,e.finalized_at,e.observed_at FROM chain_events e
     WHERE e.license_id=l.id AND e.finality_status='CONFIRMED'
       AND e.event_type IN ('LICENSE_ISSUED','LICENSE_SUSPENDED','LICENSE_RESUMED','LICENSE_REVOKED')
     ORDER BY e.block_number DESC,e.log_index DESC,e.id DESC LIMIT 1) status_event ON true
  LEFT JOIN LATERAL (SELECT e.payload FROM chain_events e WHERE e.license_id=l.id AND e.finality_status='CONFIRMED'
       AND e.event_type='LICENSE_ISSUED' ORDER BY e.block_number DESC,e.log_index DESC,e.id DESC LIMIT 1) issued ON true
  LEFT JOIN LATERAL (SELECT e.payload FROM chain_events e WHERE e.license_id=l.id AND e.finality_status='CONFIRMED'
       AND e.event_type='LICENSE_RENEWED' ORDER BY e.block_number DESC,e.log_index DESC,e.id DESC LIMIT 1) renewal ON true
  LEFT JOIN LATERAL (SELECT e.activation_key_version,e.activation_commitment FROM chain_events e
     WHERE e.license_id=l.id AND e.finality_status='CONFIRMED' AND e.event_type IN ('LICENSE_ISSUED','KEY_ROTATED')
     ORDER BY e.block_number DESC,e.log_index DESC,e.id DESC LIMIT 1) key_event ON true
  LEFT JOIN LATERAL (SELECT e.id FROM chain_events e WHERE e.license_id=l.id AND e.finality_status='CONFIRMED'
       AND e.event_type<>'ACTIVE_DEVICE_COUNT_SYNCED' ORDER BY e.block_number DESC,e.log_index DESC,e.id DESC LIMIT 1) last_event ON true
  WHERE l.id IN ('6cf561ba-3aea-40e4-b3aa-14ec2c767995','5375ecb2-1e02-4624-a827-8f46c7a9366b')
), expectations AS (
  SELECT observed.*, CASE latest_status_event
    WHEN 'LICENSE_SUSPENDED' THEN 'SUSPENDED' WHEN 'LICENSE_REVOKED' THEN 'REVOKED'
    WHEN 'LICENSE_ISSUED' THEN CASE WHEN old_expected_expiry <= now() THEN 'EXPIRED' ELSE 'ACTIVE' END
    WHEN 'LICENSE_RESUMED' THEN CASE WHEN old_expected_expiry <= now() THEN 'EXPIRED' ELSE 'ACTIVE' END
    ELSE 'PENDING_ONCHAIN' END AS old_expected_status
  FROM observed
)
SELECT *, status IS DISTINCT FROM old_expected_status AS old_status_mismatch,
       date_trunc('second',expires_at) IS DISTINCT FROM date_trunc('second',old_expected_expiry) AS old_expiry_mismatch,
       date_trunc('second',expires_at) IS DISTINCT FROM date_trunc('second',event_expected_expiry) AS event_expiry_mismatch,
       activation_key_version IS DISTINCT FROM old_expected_key_version AS old_key_version_mismatch,
       last_applied_chain_event_id IS DISTINCT FROM expected_last_event_id AS old_pointer_mismatch,
       suspended_at IS DISTINCT FROM expected_suspended_at AS old_suspension_mismatch,
       revoked_at IS DISTINCT FROM expected_revoked_at AS old_revocation_mismatch
FROM expectations ORDER BY id;

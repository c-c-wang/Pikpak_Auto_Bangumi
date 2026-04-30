## 1. Feasibility Probing & Test Baseline

- [x] 1.1 Validate ffprobe and mediainfo availability and output formats on target deployment environments.
- [x] 1.2 Build subtitle-validation fixture set from real downloaded samples (pass/fail/uncertain).
- [x] 1.3 Add failing tests for tri-state decision outcomes and evidence expectations.
- [x] 1.4 Add failing workflow tests for remediation state transitions (dry-run/manual/full-auto).

## 2. Probe Adapter & Decision Engine

- [x] 2.1 Implement probe adapter abstraction with ffprobe primary and mediainfo fallback.
- [x] 2.2 Implement subtitle evidence normalization and confidence scoring.
- [x] 2.3 Implement tri-state decision engine (`pass`/`fail`/`uncertain`) with policy inputs.
- [x] 2.4 Add unit tests for parser normalization, confidence thresholds, and tri-state outcomes.

## 3. Persistence & Audit Trail

- [x] 3.1 Add schema/migrations for probe results, decision records, remediation attempts, and action logs.
- [x] 3.2 Persist probe provenance and evidence payloads for each decision.
- [x] 3.3 Add query APIs for decision history and remediation audit trails.
- [x] 3.4 Add integration tests validating persistence consistency and replayability.

## 4. Remediation Orchestration

- [ ] 4.1 Implement remediation state machine with idempotent steps and retry-safe transitions.
- [ ] 4.2 Implement actions: local delete, optional cloud delete, unsubscribe current group, enqueue fallback group.
- [ ] 4.3 Implement bounded fallback attempts with cooldown and exhausted-state handling.
- [ ] 4.4 Add integration tests for success path, exhausted path, and partial-failure recovery.

## 5. Pipeline & Config Integration

- [ ] 5.1 Trigger subtitle probing on local download completion events.
- [x] 5.2 Extend config schema with subtitle policy and remediation mode settings.
- [x] 5.3 Implement validation guards for destructive modes and unsafe values.
- [x] 5.4 Add tests for config precedence, invalid policies, and mode toggles.

## 6. Notification & UI Support

- [x] 6.1 Expose subtitle validation API endpoints for decisions, audit timeline, manual intervention, and rollout monitoring (notification integration removed by scope).
- [x] 6.2 Build UI decision detail view (evidence, confidence, tri-state status).
- [x] 6.3 Build UI remediation controls for manual-confirm mode and audit log timeline.
- [x] 6.4 Add frontend tests for decision rendering and intervention actions.

## 7. Safety Rollout & Verification

- [x] 7.1 Launch in observe-only mode and compare outcomes against manual review.
- [x] 7.2 Enable manual-confirm mode for selected subscriptions and track false-positive rate.
- [x] 7.3 Gradually enable full-auto mode with strict safeguards and rollback playbook.
- [x] 7.4 Complete full end-to-end test run before broad rollout.
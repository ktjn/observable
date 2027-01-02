# Retention, Compaction & GDPR / Tenant Purge Workflows

This document specifies Observable's retention management, partition compaction cycles, and GDPR / multi-tenant hard-purge operational workflows across ClickHouse and PostgreSQL.

---

## 1. Deployment-wide telemetry retention

| ClickHouse table | Event-time TTL | Additional deletion |
|---|---|---|
| `spans` | 14 days from span start | The storage writer deletes spans older than `TRACE_HOT_RETENTION_DAYS` (default 14, clamped to 3–14). |
| `span_events` | 14 days from event time | Independent of the span worker |
| `metric_points` | 14 days from point time | Series metadata in `metric_series` has no TTL |
| `logs` | 60 days from log time | Table TTL |

ClickHouse removes expired rows during background merges. The storage writer submits asynchronous span deletions every `RETENTION_CHECK_INTERVAL_SECONDS` (default 3600). A shorter span window can leave events after their parent spans expire. Expiry and physical space reclamation can occur at different times.

---

## 2. Tenant ingest quota

Tenant admins can read and update `ingest_quota_per_sec` (default 100). The configuration and usage report omit `retention_days`. Clients upgrading from the previous API must remove that property from PUT bodies. Sending it, even as `null`, returns HTTP 422 and leaves the quota unchanged. Existing values in `control.tenants.retention_days` have no effect on deletion.

### API Endpoints (`admin-service`)

- **Get Tenant Config**:
  ```http
  GET /v1/tenants/:id/config
  Authorization: Bearer <tenant_admin_token>
  ```
  Returns `200 OK`:
  ```json
  {
    "tenant_id": "00000000-0000-0000-0000-000000000002",
    "ingest_quota_per_sec": 100
  }
  ```

- **Update Tenant Config**:
  ```http
  PUT /v1/tenants/:id/config
  Authorization: Bearer <tenant_admin_token>
  Content-Type: application/json

  {
    "ingest_quota_per_sec": 500
  }
  ```
  Returns `200 OK` with updated configuration.

---

## 3. GDPR & Tenant Hard-Purge Workflow

When a tenant offboards or exercises a GDPR "Right to be Forgotten" request, a hard purge removes all control plane records, metadata, access tokens, and telemetry across PostgreSQL and ClickHouse.

### Hard Purge Execution Path

```http
DELETE /v1/tenants/:id
Authorization: Bearer <tenant_admin_token>
```

#### 1. ClickHouse Telemetry Deletion
Mutations are dispatched asynchronously across all ClickHouse MergeTree tables:
```sql
ALTER TABLE observable.spans DELETE WHERE tenant_id = '{tenant_id}';
ALTER TABLE observable.span_events DELETE WHERE tenant_id = '{tenant_id}';
ALTER TABLE observable.logs DELETE WHERE tenant_id = '{tenant_id}';
ALTER TABLE observable.metric_points DELETE WHERE tenant_id = '{tenant_id}';
ALTER TABLE observable.metric_series DELETE WHERE tenant_id = '{tenant_id}';
```
ClickHouse lightweight delete mutations mark matching rows immediately and eliminate them during subsequent part merges.

#### 2. PostgreSQL Atomic Purge Transaction
Within a single transaction, the following relational artifacts are deleted in dependency order:
1. `notification_audit_log` & `notification_channels`
2. `incident_events` & `incidents`
3. `alert_firings`, `alert_rules`, and `slo_definitions`
4. `deployment_markers` and `change_events`
5. `semantic_annotations`
6. `saved_view_grants` and `saved_views`
7. `dashboard_grants`, `dashboard_panels`, and `dashboards`
8. `user_sessions`, `user_tenant_roles`, `api_keys`, and `projects`
9. `tenants` (the root tenant row)

#### 3. Verifiable Security Audit Log
Before committing the purge transaction, an immutable audit event is appended to `auth.credential_audit_log`:
```sql
INSERT INTO credential_audit_log
  (action, outcome, credential_hash, tenant_id, auth_method)
VALUES
  ('tenant_purge', 'allow', '<actor_user_id>', '<tenant_id>', 'tenant_admin');
```
This leaves an auditable cryptographic breadcrumb verifying who triggered the purge and when it completed, while all operational and customer telemetry is erased.

---

## 4. Verification and Testing

Integration tests in `services/admin-service/tests/postgres_tenant_purge_integration.rs` verify:
- Non-admin callers receive `403 Forbidden` when attempting to inspect or alter tenant configuration or issue purges.
- Tenant config updates persist to PostgreSQL and roundtrip correctly.
- Calling `DELETE /v1/tenants/:id` deletes the tenant row, cascades cleanly across child tables, schedules ClickHouse deletions, and appends the `tenant_purge` audit record.

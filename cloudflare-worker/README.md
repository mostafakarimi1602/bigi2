# BIGI GPT Cloudflare Worker — D1 Migration Guide

> **Status notice:** Staging migration commands documented below have **NOT** been executed.
> Wrangler is not installed in this offline workspace, so the exact installed CLI version and
> flags still require runtime verification on a machine where Wrangler is installed before
> running any command.

## Target Configuration (Staging Only)

Verified from `wrangler.toml`:

- **Worker name:** `bigi-gpt-staging`
- **D1 binding:** `DB`
- **D1 database name:** `bigi-gpt-staging-db`
- **D1 database ID:** `d7d36e0d-95c3-48b8-8c36-ca834be4c117`
- **Migrations directory:** `migrations`
- **Environment:** `staging`

No production D1 database is configured in `wrangler.toml`. Never run staging commands
against a production database.

## Authoritative Migration Tracking Architecture

1. **Authoritative tracker:** Cloudflare Wrangler's native `d1_migrations` table is the **single
   authoritative** migration tracking mechanism for future migrations (`0007+`).
2. **Legacy table preserved:** The custom `migrations` table created by
   `0001_initial_schema.sql` remains intact solely as a **legacy historical artifact** because
   immutable migrations `0001–0006` reference it.
3. **Immutability of `0001–0006`:** Do **not** edit historical migrations `0001–0006`, do **not**
   drop the `migrations` table, and do **not** remove historical tracking statements.
4. **Rules for future migrations (`0007+`):**
   - Use ordered four-digit numeric prefixes (e.g., `0007_<description>.sql`).
   - Do **not** insert records into the custom `migrations` table.
   - Apply migrations exclusively through Wrangler's `d1 migrations` workflow.
   - Never treat a future migration as applied merely because a custom `migrations` row exists.

## Migration Scripts (`package.json`)

These scripts use documented Wrangler v4 syntax and **must be verified with the installed
Wrangler CLI** (`wrangler --version`, `wrangler d1 migrations list --help`,
`wrangler d1 migrations apply --help`) before first execution.

| Script | Exact Command | Purpose |
|---|---|---|
| `migrate:local:list` | `wrangler d1 migrations list bigi-gpt-staging-db --local` | Inspect pending migrations on the local Wrangler D1 database without applying them |
| `migrate:local:apply` | `wrangler d1 migrations apply bigi-gpt-staging-db --local` | Apply pending migrations to the local Wrangler D1 database only |
| `migrate:staging:list` | `wrangler d1 migrations list bigi-gpt-staging-db --remote` | Inspect migration status on remote staging D1 (**requires explicit approval**) |
| `migrate:staging:apply` | `wrangler d1 migrations apply bigi-gpt-staging-db --remote` | Apply pending migrations to remote staging D1 (**requires explicit approval & baseline check**) |

## Mandatory Safety Protocol Before Any Staging Migration

**Never** assume the existing staging database is empty or that `d1_migrations` and `migrations`
are synchronized. Do **not** run `wrangler d1 migrations apply` against an existing database
until **all** of the following steps are completed under explicit approval:

1. **Read-only inspection:** Inspect the actual physical schema (`sqlite_master`, table info,
   indexes, triggers) **and** both tracking tables (`d1_migrations` and `migrations`) on
   `bigi-gpt-staging-db`.
2. **Baseline reconciliation (separate approved step):** If historical migrations were applied
   manually outside `d1_migrations`, reconcile `d1_migrations` only for migrations whose
   physical schema is 100% verified — never re-run `0001–0005` on top of an already-migrated
   database.
3. **Explicit approval:** Obtain explicit user approval before running any remote inspection,
   baseline update, or `migrate:staging:apply`.
4. **D1 runtime validation before deploy:** Cloudflare D1 / `workerd` compatibility has **not**
   yet been proven by real staging tests. Before deploying this Worker build, validate:
   - `PRAGMA foreign_keys = ON` behavior in `0001`/`0002` inside D1's implicit migration tx.
   - Migration `0004` (`usage_events.reservation_token`, partial unique index, triggers) and
     `0006` (`trg_quota_reservations_commit_state_guard` with `RAISE(ABORT, ...)`).
   - Migration `0005` (`users.registration_state`, `users.registration_expires_at`).
   - Atomic `db.batch()` rollback semantics for `QUOTA-01` and `AUTH-01`.
   - Resulting physical schema matches Worker queries (the Worker does not auto-check schema
     version on boot or in `/api/health`).

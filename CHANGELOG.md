# Changelog

## v1.4.3 — 2026-12-08

This release includes the request logging changes that were documented in v1.4.2 but omitted from its release commit.

- ✨ Feature: split the Request Logs section into Website Logs and Error Logs, with the error view limited to HTTP 4xx and 5xx responses
- ✨ Feature: stream new request logs over SSE with five-second heartbeat acknowledgements, automatic reconnection, and replay of missed entries
- ✨ Feature: display daily logs in a scrollable JSON console with optional auto-follow and an anchored calendar for selecting a year, month, and day
- ♻️ Refactor: use Beijing time (UTC+08:00) for log dates, timestamps, and archive boundaries, and reindex existing request records by Beijing date
- ♻️ Refactor: write request events as daily JSONL files and compress completed seven-day periods into archives named by date range
- 💥 Breaking: use `REQUEST_LOG_LIMIT` as the per-volume request count, with a default of 50,000, and retain all request rows for date-based queries
- 💥 Breaking: return the selected day's request logs through the admin API with `start_date`, `request_time`, and `request_id` fields
- ✅ Test: cover error filtering, live delivery, reconnection, heartbeat acknowledgements, day boundaries, and log rotation and archiving

## v1.4.2 — 2026-12-07

- 🔖 Release: update to v1.4.2. The request logging changes were delivered in v1.4.3.

## v1.4.1 — 2026-12-06

- ✨ Feature: add password recovery using the account's bound email address
- ✨ Feature: add dedicated sign-in pages, password visibility controls, and a return-to-sign-in link on the registration page
- ✨ Feature: add a dark-mode logo and indeterminate wave loading indicators for page transitions, sign-in, and uploads
- ✨ Feature: accumulate files in the upload queue and let users cancel an active upload while keeping unfinished files available for retry
- ✨ Feature: add per-user administration actions, including email editing and individual account deletion
- 🐛 Fix: fill sticky file table headers edge to edge while retaining rounded list corners
- 🐛 Fix: show stacked error notifications for five seconds with quick upward dismissal
- ♻️ Refactor: share the download and admin sign-in template and reuse the workspace layout
- 💥 Breaking: require verified administrator sessions when MFA is enforced and revoke existing administrator sessions that lack verification
- 📝 Docs: simplify local and Docker setup instructions in the README
- ✅ Test: cover password recovery, authentication page sessions, and upload cancellation
- 🔖 Release: update to v1.4.1 and streamline the full deployment archive contents

## v1.4.0 — 2026-11-23

- ✨ Feature: add sortable file lists, row selection, and a file action menu
- ✨ Feature: support file copy, rename, and sortable modification timestamps
- ✨ Feature: let users choose a temporary download link's expiration
- ✨ Feature: default uploads to the current folder and allow explicit root uploads
- ✨ Feature: refresh responsive layouts, theme transitions, and SVG file icons
- ✨ Feature: validate registration fields on blur and show password strength feedback
- ✨ Feature: accept registration passwords containing letters and digits without requiring punctuation
- 🐛 Fix: keep the active directory expanded and stabilize sidebars during scrolling
- 🐛 Fix: preserve user filters in operation and request logs
- ♻️ Refactor: organize the download, admin, and registration sites by feature
- ♻️ Refactor: separate shared navigation, presentation, and asset routing
- 💥 Breaking: switch dependency installation and deployment builds from npm to pnpm
- 💥 Breaking: restrict new self-service usernames to letters, digits, and underscores
- ✅ Test: cover deep links, file operations, registration, and host isolation
- 🔖 Release: package the complete v1.4.0 deployment archive and checksum

## v1.3.3 — 2026-11-03

- ✨ Feature: let administrators copy invitation links for new and existing codes
- ✨ Feature: prefill and lock the invitation code when opening a registration link
- ✅ Test: cover invitation links and confirm that codes stay out of HTTP request URLs

## v1.3.2 — 2026-10-24

- ✨ Feature: reuse uploaded bytes after a SHA-256 proof while retaining separate file records
- ✨ Feature: append numbers to duplicate upload names without changing their extensions
- ⚡ Performance: filter reuse candidates by size and compute upload hashes in a WASM worker
- ⚡ Performance: index file-to-blob references to speed up reconciliation
- 🐛 Fix: reject missing blobs and fall back to normal uploads when reuse challenges expire
- 🐛 Fix: recheck sessions and file ownership after reading file modification requests
- 🐛 Fix: retry failed upload cleanup and preserve file records when storage deletion fails
- 🐛 Fix: count shared physical bytes once in the storage overview
- 🔧 Chore: load the local .env file on startup and remove obsolete trusted-cookie logic
- ✅ Test: cover deduplication, concurrent naming, worker cancellation, and revoked sessions

## v1.3.1 — 2026-10-19

- 🐛 Fix: place uploads without a folder in the uploader's personal folder
- 🐛 Fix: apply administrator file privileges only on the management site
- 🐛 Fix: preserve existing MFA data when its encryption key is missing
- ♻️ Refactor: return folder metadata consistently in file and folder lists
- 💥 Breaking: treat an empty upload folder as the uploader's personal folder instead of the shared root
- ✅ Test: cover upload paths, file visibility, and authentication boundaries

## v1.3.0 — 2026-10-09

- ✨ Feature: guide newly registered users through the download site on their first login
- ✨ Feature: persist onboarding progress and migrate existing accounts as already onboarded
- ✅ Test: cover first-login behavior, subsequent logins, and database migration

## v1.2.2 — 2026-10-08

- 🐛 Fix: allow administrators to delete users created through invitations
- 🐛 Fix: clear invitation-use references and transfer owned files, folders, and invitations on account deletion
- ✅ Test: verify invited-account deletion and ownership transfer

## v1.2.1 — 2026-10-08

- ✨ Feature: add an invitation-only registration site and an admin invitation manager
- ✨ Feature: support invitation expiry, usage limits, and username availability checks
- ♻️ Refactor: share encrypted request handling between login and registration
- 💥 Breaking: return folder records with ownership and creation timestamps in place of folder path strings
- 🔧 Chore: add registration-domain and reverse proxy configuration examples
- ✅ Test: cover registration, single-use invitations, and separate host policies

## v1.2.0 — 2026-10-08

- ✨ Feature: create, browse, move, and delete empty folders
- ✨ Feature: add file and folder selection with cut-and-paste operations
- 🐛 Fix: revalidate cached static assets with ETags
- ✨ Feature: persist folder records and include folder paths in file listings
- ✅ Test: cover folder visibility, movement, and deletion rules

## v1.1.5 — 2026-09-18

- ✨ Feature: support authenticator codes and passkeys as second factors for password login
- ✨ Feature: record login methods, authenticator changes, and passkey changes in the audit log
- 🐛 Fix: bind second-factor passkey assertions to the verified account and session
- 🔖 Release: automate creation of complete deployment archives and checksums
- 📝 Docs: remove the obsolete v0.3.0 upgrade guide

## v1.1.0 — 2026-09-15

- ✨ Feature: add passkey enrollment, removal, and login
- 🔧 Chore: add management-domain and OpenResty configuration examples
- 💥 Breaking: move the management UI to a dedicated origin and retire the legacy /admin paths
- 📝 Docs: document passkey setup and the management-domain migration

## v1.0.0 — 2026-09-14

- ✨ Feature: let users enroll or replace an authenticator from account settings
- ✨ Feature: generate authenticator QR codes locally
- 🐛 Fix: bind identity-verification tokens to the current session and intended action
- 💥 Breaking: require a one-time identity-verification token for self-service password changes
- ✅ Test: cover account verification, authenticator replacement, and transfer behavior

## v0.4.4 — 2026-09-13

- 🐛 Fix: revoke affected download links during account deletion
- 💥 Breaking: retain and transfer files instead of deleting them with an account
- ✅ Test: verify deletion results and file ownership after transfer

## v0.4.3 — 2026-09-13

- ✨ Feature: add a site-wide bandwidth budget and a secondary local file store
- ✨ Feature: separate operation records from HTTP request logs and archive logs by date
- ✨ Feature: add a storage overview and resizable navigation sidebar
- 🐛 Fix: make long admin tables scroll and skip unsafe storage reconciliation when a mount is unavailable
- ✅ Test: cover local storage, disk usage, log archival, sidebar sizing, and bandwidth limits

## v0.3.0 — 2026-09-12

- ✨ Feature: add the download site, administration console, and SQLite-backed account management
- ✨ Feature: support file uploads, Range downloads, temporary links, and per-account bandwidth limits
- 🔧 Chore: provide Docker Compose and reverse proxy deployment examples
- 🔖 Release: record the initial version available in repository history

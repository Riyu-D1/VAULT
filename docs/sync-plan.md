# VAULT sync and backup plan

This document is design-only beyond the external-drive snapshot feature implemented in VAULT Desktop. No cloud sync is required for v1.

## Current local-first model

- The user chooses a memory folder. Plain Markdown files are canonical and portable.
- `.engram/` inside the folder is a derived SQLite/FTS/vector index and can be rebuilt.
- The Tauri app watches no remote service, uses no account, and stores only desktop configuration in the application config directory.
- Writes are note-level Markdown operations. Obsidian imports are content-addressed and re-runnable.

## Implemented: external-drive snapshots

VAULT Desktop can copy snapshots to a user-chosen folder on an external drive.

- The user chooses a destination such as `/Volumes/Archive/VAULT Backups`.
- Snapshots are timestamped directories.
- Copying is deterministic and file-content checked. Unchanged files are hard-linked or skipped where the platform permits; changed files are replaced; deleted source files are not propagated destructively during a normal copy.
- A scheduler checks while the app is running. If the drive is absent, the snapshot waits until the drive is connected.
- Snapshots include `.engram/` for fast restore, but because it is rebuildable it can be excluded in a future compact mode.
- Restore is intentionally manual in v1: copy a snapshot back or point VAULT at it. Automatic restore is dangerous because it can overwrite newer local edits.

Recommended backup interval is 24 hours. The external drive remains the user's physical backup boundary; no personal data leaves the machine.

## Later Mac ↔ iPhone options

### Option A: iCloud Drive folder (simplest)

Store the VAULT folder inside iCloud Drive, for example `~/Library/Mobile Documents/com~apple~CloudDocs/VAULT`.

Pros:
- least custom infrastructure;
- file-provider conflict copies are visible to users;
- Markdown remains inspectable in Files;
- good fit for single-user, mostly one-device-at-a-time editing.

Cons:
- sync is asynchronous and opaque;
- simultaneous edits create conflicted copies rather than semantic merges;
- iOS file-provider behavior is not ideal for many small files;
- `.engram` should be device-local and excluded or rebuilt, not synced as a database.

If chosen, the mobile app should write through a small journal/queue, never assume freshly written files are immediately materialized, and rebuild `.engram` locally on each device.

### Option B: CRDT relay (better realtime collaboration)

Represent note documents as Automerge/Yjs documents and sync encrypted update blobs through a small relay. Markdown export remains the canonical interchange format, but the CRDT becomes the realtime editing transport.

Pros:
- simultaneous edits merge cleanly;
- offline-first mobile editing;
- precise document updates rather than whole-file sync;
- can support end-to-end encryption.

Cons:
- substantial complexity: identity, key management, compaction, document lifecycle, deletion semantics;
- Markdown/CRDT boundary must be carefully designed to preserve Obsidian compatibility;
- a relay introduces infrastructure even if it stores only encrypted blobs.

### Recommendation

Start with iCloud Drive for personal single-user sync. Keep notes plain Markdown and indexes local. Add a small sync-status surface and conflict-copy resolution UI before considering CRDTs. Revisit a CRDT relay only when realtime multi-device editing becomes a core requirement.

## Data safety rules for any future sync

1. Never sync secrets, `.env`, API keys, or desktop app config.
2. Never treat the SQLite index as canonical; rebuild it per device.
3. Never auto-delete user files to resolve conflicts.
4. Preserve stable note paths and deterministic IDs.
5. Make sync explainable: show pending uploads/downloads, conflicts, and last successful sync.
6. Keep an opt-in local-only mode forever.

# Import an older MiBo personality and working rules

This is an optional, manual utility for the EasyMint source checkout. It is not run at startup or installed as a background migration. Use the project's Node version and installed npm dependencies.

1. Quit EasyMint and stop the MiBo service that uses the chosen directory.
2. Preview: `node scripts/migrate-mibo-settings.mjs --root <data-root>`
3. Apply after reviewing the listed paths: `node scripts/migrate-mibo-settings.mjs --root <data-root> --apply`

Pass the EasyMint or standalone MiBo data root that contains the `mintbot` subdirectory, not a project folder or the `mintbot` subdirectory itself. There is no implicit default path.

The utility copies only the text saved by the old personality/work-rules editor. `SOUL.md` takes precedence; older `profile.json.role` is read only when it is absent. Existing new persona settings or growth files are not overwritten. If the current preferences already contain a rules field, its value is respected, including an intentionally empty value. A reset blocks re-import. Long legacy personas that cannot fit the current field and unsupported files are reported for manual review; no text is truncated. Original files remain in place.

Output contains relative paths, actions, and statuses, not stored text. `would-write` is a dry-run proposal; `applied` is a successful write; `conflict-preserved` means the current setting won. Exit code 1 indicates a file needs attention or the data root was in use; other eligible fields may already have migrated and can safely be previewed again. Exit code 2 indicates incorrect arguments.

No files are deleted. Conversation history, memory, devices, pairing and credentials are outside the utility's scope.

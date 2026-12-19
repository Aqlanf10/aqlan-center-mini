# Archived Staging recovery profile

Explicit offline rehearsal only. It does not enable patient numbering or change runtime startup, ordinary migration discovery, or Railway data. Never point the rehearsal at an existing project database or use the result as a live cutover.

- Start a disposable PostgreSQL 18 server reachable on IPv4 loopback, with a new empty database named `aqlan_stage_recovery_<nonce>` (8–35 lowercase ASCII letters, digits or underscores in the suffix).
- Set `DATABASE_URL` to its explicit `127.0.0.1` TCP URI and `DOCUMENTS_DIR` to a new nonexistent path under an isolated directory. Use `npm run restore:full -- archive.tar.gz --stage-legacy-profile`. No non-empty-target override is permitted.
- The profile binds the 33 historical files by SHA-256 to the archive's recorded SQL migration ledger. Ordinary migration discovery never opens this subdirectory. The archive does not supply executable migrations, and the rehearsal neither replays nor adopts archived registry rows.
- If any step fails, discard the disposable target. Live rollout, writer cutover, and non-reuse of future numbers need separate evidence.

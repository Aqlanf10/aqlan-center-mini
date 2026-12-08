# Schema payload for the Mini transfer rehearsal only

These 15 byte-for-byte migration payloads come from Aqlan Center source
`2a043beb6efc6c77b83542d5e67db25d2887d9af`. This directory is outside the
live migration loader. Do not apply these files manually to Staging or Production.

- Already identical in Mini: 0074, 0079, 0081, 0082. Existing 0080 belongs to Mini and is kept in place.
- Not transferred: 0103 and 0104 (experimental numbering authority and handoff).
- Compare by checksum, not by number: experimental 0106 is owner setup; Mini's already-recorded
  stage-recovery 0106 is the orthodontic assessment verifier. The experimental SQL cannot run
  as 0106 in Mini. Staging needs new non-conflicting, reviewed migration IDs and matching
  runtime/build/restore registration.
- The payload includes workforce linkage, owner/grants, orthodontics, inventory, lab and insurance.
  Source owner setup must not become a second independent authority beside Mini's existing proof.
  An empty table on a test schema is not proof that durable-session or permission cutover works.

Run `node scripts/rehearse-mini-port-schema.cjs` for an external-connection-free PGlite rehearsal.
This runs all Mini migration SQL locally on an in-memory database, adds only synthetic Mini file
number state, applies the candidate payload, and checks the prior numbering definitions, sequence,
existing patient number, policy, retired aliases and next number. This is not native PostgreSQL 18,
historical real-data replay, restore verification or production approval.

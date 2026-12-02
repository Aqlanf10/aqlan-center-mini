# Staff registration and booking

`patients.create` and `appointments.create` are independent per-account decisions. The existing reception and administrator defaults remain available. Doctors inherit their current `canAddPatient` setting for registration. Cashier, accountant and assistant accounts require an explicit grant to use the corresponding form.

| Operation | Entry point | Result for a newly granted account |
| --- | --- | --- |
| Register | `/staff/intake` and `POST /api/patients` | Name, phone and file identifier. A potential duplicate requires explicit confirmation and returns a generic warning. |
| Book | `/staff/intake` and `POST /api/appointments` | Date, time and appointment ID for one selected patient. The form accepts the exact patient file number. Assistant access is limited to patients with a visit today. The existing capacity check applies. |

The new registration form accepts basic identity fields. Opening balances, full clinical files, directory search, schedule reads, capacity overrides, AI tool admission and bulk import retain their separate permissions. The released doctor form can still book a first appointment for a known patient ID. The doctor is assigned using the current account link. The new exact-file-number form requires an existing doctor ownership witness, and returns the same refusal for an unknown or inaccessible file. Patient and visit witnesses for new scoped reads use `NOWAIT` and return a retryable 409 on contention.

Creating either record rechecks the current account on the database connection that performs the insert. Existing waiting-list conversions, confirmations of booking requests, planned sessions, visit follow-ups and AI booking also enforce cancellation of booking access. CSV import and patient creation from signing a walk-in visit, opening its patient file, confirming its booking or using the existing AI registration tool enforce a denied registration grant. Existing patient resolution in those visit workflows can continue without creating another file.

The PostgreSQL evidence in `__tests__/postgres/staff-intake.test.ts` exercises the HTTP handlers with signed sessions, limited response fields, same-session revocation and revocation during a wait on the registration or booking lock.

# Runbook: Organization Privacy Operations

> Status: maintained
> Applies to: platform administrators exporting or deleting an organization, and the daily privacy retention task
> Last verified: 2027-01-01
> Source of truth: `docs/runbooks/organization-privacy-operations.md`

Source files:

- `api/src/services/privacy/organization-deletion.service.ts`
- `api/src/services/privacy/organization-export.service.ts`
- `api/src/services/privacy/organization-search.service.ts`
- `api/src/services/privacy/retention.service.ts`
- `api/src/trpc/routers/platform.ts`
- `react-spa/src/components/PlatformOrganizationsSection.tsx`
- `react-spa/src/components/PlatformOrganizationDeleteDialog.tsx`

## Platform administration screen

The new controls are only visible to platform administrators. Organizations do not see any
new button or route.

1. Open **Platform administration**, section **Schools**.
2. Search by name with at least two characters, or by exact organization id. Disposable
   test organizations named `[client-canary]...` are hidden from name searches unless
   the search text contains `canary`, but an exact id always finds them. The id is also
   in every receipt, which is what lets an operator locate a restored school.
3. Select a school to see its summary: people, classrooms, groups, rules, computers,
   requests, schedules and invitations.

## Download the organization data

Select the school and choose **Download data**. The browser saves a JSON file with
`formatVersion`, `exportedAt`, and the organization data: people (name, email, role, join
date), classrooms, groups with their rules, computers, schedules, requests, requested and
approved applications, invitations, sign-up requests, action log and the health reports of
its computers.

The export uses an explicit hand-written list of allowed columns, never `SELECT *`. It does
not include passwords, `google_id`, tokens, hashes, PINs, push keys or addresses, or Stripe
identifiers. The read runs in a read-only `repeatable read` transaction. An
`organization.exported` entry is appended to the organization action log without names.

Download the school data **before uninstalling its computers**: once a computer is
removed it no longer appears in the export. Health reports of computers already removed
disappear on their own within at most 30 days.

## Delete an organization

1. Select the school and choose **Delete school**.
2. Review what will be deleted and the irreversible warning. If any blocking reason
   appears, the confirm button is not shown; resolve that dependency first.
3. Type the exact organization name, including case, spaces and accents.
4. Confirm. The deletion runs in one database transaction. When it finishes, the receipt
   is downloaded automatically and stays on screen with **Download again** until it is
   closed or another school is selected. Keep the receipt for **90 days**, the lifetime of
   backup copies.

Deletion is refused when any classroom still has a machine, when Stripe billing records
exist, when a classroom, group or person is shared with another school, when a group is
used outside the school (classroom, schedule, machine exemption, role or notification), or
when a rule of another school is bound to one of its classrooms.

The receipt and the deletion note contain only identifiers (school, deleted account ids,
classrooms, groups) and counts. Platform administrator accounts are kept, so their ids
are not listed. The note is stored in `cp_mutation_operations` with operation type
`organizations.delete`, idempotency key equal to the organization id, `organization_id`
set to `null`, and status `completed`. It lets an operator repeat the deletion after
restoring a backup without keeping names, emails or computer names.

## Repeat a deletion after restoring a backup

Restoring a backup may bring back an organization and related rows that were already
deleted. The saved receipt and the `organizations.delete` note tell you which identifiers
belonged to it.

1. Restore the backup using the normal restore procedure.
2. Keep the original receipt from the deletion. If the restored copy is old enough that
   the note is missing, the receipt still lists the deleted identifiers and date.
3. From platform administration, search the restored organization by its exact id from
   the receipt and run **Delete school** again with its exact name. Resolve any new
   blocking reasons first; never bypass a refusal.
4. Repeating a deletion that already completed returns success with the same note and
   receipt. A deletion after a restore removes the restored rows and keeps a single note
   for the same organization id.
5. Check that the identifiers from the receipt no longer appear outside the deletion note.
   Keep the receipt for 90 days after the final deletion.

## Daily privacy retention task

The gateway runs the privacy retention task once a day, guarded by a PostgreSQL advisory
lock so two instances never run it at the same time. The retention period is a constant in
code, not an environment variable.

- Rows older than 12 months: access requests, application requests, action log, billing
  audit log, health reports, invitations and accounts without an organization.
- Health reports older than 30 days whose hostname matches no registered machine in
  `hostname` or `reported_hostname` (case-insensitive).
- Disposable canary organizations: at most 50 per run, one transaction each. A school is
  deleted only when its name starts with `[client-canary]`, it has at least one account and
  every account uses the exact `@test.local` domain, it was created more than 7 days ago and
  after `CANARY_CLEANUP_SINCE = 2027-01-02T00:00:00Z`, none of its machines was seen in the
  last 3 days, and every other deletion check passes. Machines of an eligible canary
  organization are forgotten with `removeMachines` in the same transaction. The cutoff
  constant is intentional: schools created before it are never deleted automatically and
  require a separate, explicit authorization.
- If a canary deletion fails, the failure is logged with its organization id and the task
  continues with the next candidate.

import { sql } from 'drizzle-orm';

import { openpathDb, openpathSchema } from '../openpath.js';
import { removeMachines, type DbExecutor } from '../../openpath/domain-db.js';

// Owning module for OpenPath-owned tables touched by organization export and
// deletion. Deletion runs inside the caller's ClassroomPath transaction so all
// rows commit or roll back together.
export { openpathSchema };

export async function removeOrganizationMachines(
  executor: unknown,
  classroomIds: readonly string[]
): Promise<Array<{ id: string; hostname: string }>> {
  if (classroomIds.length === 0) return [];
  const list = sql.join(
    classroomIds.map((id) => sql`${id}`),
    sql`, `
  );
  return removeMachines(
    executor as unknown as DbExecutor,
    sql`classroom_id = ANY(ARRAY[${list}]::text[])` as unknown as Parameters<
      typeof removeMachines
    >[1]
  );
}

/**
 * Deletes the classroom rows of an organization. The caller has locked them
 * and either verified there are no machines or forgotten them with
 * removeOrganizationMachines in the same transaction.
 */
export async function deleteOrganizationClassrooms(
  executor: Pick<typeof openpathDb, 'execute'>,
  classroomIds: readonly string[]
): Promise<number> {
  if (classroomIds.length === 0) return 0;
  const list = sql.join(
    classroomIds.map((id) => sql`${id}`),
    sql`, `
  );
  const result = await executor.execute<{ id: string }>(sql`
    DELETE FROM classrooms
    WHERE id = ANY(ARRAY[${list}]::text[])
    RETURNING id
  `);
  return result.rows.length;
}

export async function deleteOrphanClassroomWithoutLink(
  executor: Pick<typeof openpathDb, 'execute'>,
  classroomId: string
): Promise<void> {
  await executor.execute(sql`
    DELETE FROM classrooms
    WHERE id = ${classroomId}
      AND NOT EXISTS (
        SELECT 1 FROM cp_organization_classrooms WHERE classroom_id = ${classroomId}
      )
  `);
}

export async function deleteOrphanGroupWithoutLink(
  executor: Pick<typeof openpathDb, 'execute'>,
  groupId: string
): Promise<void> {
  await executor.execute(sql`
    WITH deleted_rules AS (
      DELETE FROM whitelist_rules
      WHERE group_id = ${groupId}
        AND NOT EXISTS (
          SELECT 1 FROM cp_organization_groups WHERE group_id = ${groupId}
        )
      RETURNING id
    )
    DELETE FROM whitelist_groups
    WHERE id = ${groupId}
      AND NOT EXISTS (
        SELECT 1 FROM cp_organization_groups WHERE group_id = ${groupId}
      )
  `);
}

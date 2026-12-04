import { and, asc, eq, inArray } from 'drizzle-orm';

import { openpathDb, userFavoriteClassrooms } from '../openpath.js';

// Owning module for user_favorite_classrooms (OpenPath table, per-user classroom
// favorites). Pure per-user preference: no agent-visible state, so no notify.

export async function listFavoriteClassroomIdsForUser(params: {
  userId: string;
  classroomIds: readonly string[];
}): Promise<string[]> {
  if (params.classroomIds.length === 0) {
    return [];
  }

  const rows = await openpathDb
    .select({ classroomId: userFavoriteClassrooms.classroomId })
    .from(userFavoriteClassrooms)
    .where(
      and(
        eq(userFavoriteClassrooms.userId, params.userId),
        inArray(userFavoriteClassrooms.classroomId, [...params.classroomIds])
      )
    )
    .orderBy(asc(userFavoriteClassrooms.createdAt), asc(userFavoriteClassrooms.classroomId));

  return rows.map((row) => row.classroomId);
}

export async function addFavoriteClassroom(userId: string, classroomId: string): Promise<void> {
  await openpathDb
    .insert(userFavoriteClassrooms)
    .values({ userId, classroomId })
    .onConflictDoNothing({
      target: [userFavoriteClassrooms.userId, userFavoriteClassrooms.classroomId],
    });
}

export async function removeFavoriteClassroom(userId: string, classroomId: string): Promise<void> {
  await openpathDb
    .delete(userFavoriteClassrooms)
    .where(
      and(
        eq(userFavoriteClassrooms.userId, userId),
        eq(userFavoriteClassrooms.classroomId, classroomId)
      )
    );
}

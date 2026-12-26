import {
  addFavoriteClassroom,
  listFavoriteClassroomIdsForUser,
  removeFavoriteClassroom,
} from '../../db/openpath-repos/user-favorite-classrooms.repo.js';
import { assertClassroomAccess } from '../../lib/tenant-access.js';
import { getAccessibleClassroomIds } from '../org-classroom-membership.service.js';

export interface FavoriteClassroomsResult {
  classroomIds: string[];
}

// Favorites are stored per user in the shared OpenPath table and scoped to the
// caller's organization on read, so a user in several organizations only sees
// favorites of the organization they are acting in.
export async function listFavoriteClassroomsForTenant(params: {
  organizationId: string;
  userRole: string | undefined;
  userId: string;
}): Promise<FavoriteClassroomsResult> {
  const classroomIds = await getAccessibleClassroomIds(params);
  return {
    classroomIds: await listFavoriteClassroomIdsForUser({ userId: params.userId, classroomIds }),
  };
}

export async function setFavoriteClassroomForTenant(params: {
  organizationId: string;
  userRole: string | undefined;
  userId: string;
  classroomId: string;
  favorite: boolean;
}): Promise<FavoriteClassroomsResult> {
  if (params.favorite) {
    const { organizationId, userRole, userId } = params;
    await assertClassroomAccess(
      { organizationId, userRole, user: { sub: userId } },
      params.classroomId
    );
    await addFavoriteClassroom(params.userId, params.classroomId);
  } else {
    await removeFavoriteClassroom(params.userId, params.classroomId);
  }

  return listFavoriteClassroomsForTenant(params);
}

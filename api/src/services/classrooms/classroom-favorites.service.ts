import {
  addFavoriteClassroom,
  listFavoriteClassroomIdsForUser,
  removeFavoriteClassroom,
} from '../../db/openpath-repos/user-favorite-classrooms.repo.js';
import { assertOrgClassroomAccess } from '../../lib/tenant-access.js';
import { getOrgClassroomIds } from '../org-classroom-membership.service.js';

export interface FavoriteClassroomsResult {
  classroomIds: string[];
}

// Favorites are stored per user in the shared OpenPath table and scoped to the
// caller's organization on read, so a user in several organizations only sees
// favorites of the organization they are acting in.
export async function listFavoriteClassroomsForTenant(params: {
  organizationId: string;
  userId: string;
}): Promise<FavoriteClassroomsResult> {
  const classroomIds = await getOrgClassroomIds({ organizationId: params.organizationId });
  return {
    classroomIds: await listFavoriteClassroomIdsForUser({ userId: params.userId, classroomIds }),
  };
}

export async function setFavoriteClassroomForTenant(params: {
  organizationId: string;
  userId: string;
  classroomId: string;
  favorite: boolean;
}): Promise<FavoriteClassroomsResult> {
  if (params.favorite) {
    await assertOrgClassroomAccess(params.organizationId, params.classroomId);
    await addFavoriteClassroom(params.userId, params.classroomId);
  } else {
    await removeFavoriteClassroom(params.userId, params.classroomId);
  }

  return listFavoriteClassroomsForTenant(params);
}

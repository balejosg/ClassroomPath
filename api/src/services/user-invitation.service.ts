import {
  createOrganizationInvitation,
  listOrganizationInvitations,
  revokeOrganizationInvitation,
} from './invitations.service.js';

export async function createOrganizationUser(params: {
  organizationId: string;
  actedBy: string;
  email: string;
  name: string;
  role: 'admin' | 'teacher';
  locale?: string | null;
}) {
  return createOrganizationInvitation({
    organizationId: params.organizationId,
    invitedBy: params.actedBy,
    email: params.email,
    name: params.name,
    role: params.role,
    locale: params.locale,
  });
}

export { listOrganizationInvitations, revokeOrganizationInvitation };

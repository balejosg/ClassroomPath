import { cpTrpcReact } from './dual-trpc-provider';

export function useOnboardingStatus(options = {}) {
  return cpTrpcReact.onboarding.status.useQuery(undefined, options);
}

export function useListOrganizations(options = {}) {
  return cpTrpcReact.onboarding.listOrganizations.useQuery(undefined, options);
}

export function useCreateOrganization() {
  return cpTrpcReact.onboarding.createOrganization.useMutation();
}

export function useWaitForInvitation() {
  return cpTrpcReact.onboarding.waitForInvitation.useMutation();
}

export function useCancelWaiting() {
  return cpTrpcReact.onboarding.cancelWaiting.useMutation();
}

export function useRefreshSession() {
  return cpTrpcReact.auth.refresh.useMutation();
}

export function useCreateBillingCheckout() {
  return cpTrpcReact.billing.createCheckout.useMutation();
}

export function useCreateManualBillingRequest() {
  return cpTrpcReact.billing.createManualRequest.useMutation();
}

export function usePlatformManualBillingRequests(options = {}) {
  return cpTrpcReact.billing.listManualRequests.useQuery(undefined, options);
}

export function useApproveManualBillingRequest() {
  return cpTrpcReact.billing.approveManualRequest.useMutation();
}

export function useRejectManualBillingRequest() {
  return cpTrpcReact.billing.rejectManualRequest.useMutation();
}

export function usePlatformEntitlements(options = {}) {
  return cpTrpcReact.billing.listEntitlements.useQuery(undefined, options);
}

export function useBillingAuditTrail(
  input?: { organizationId?: string; requestId?: string },
  options = {}
) {
  return cpTrpcReact.billing.getAuditTrail.useQuery(input, options);
}

// Pending users hooks (admin only)
export function usePendingUsers(options = {}) {
  return cpTrpcReact.pendingUsers.list.useQuery(undefined, options);
}

export function useApproveUser() {
  return cpTrpcReact.pendingUsers.approve.useMutation();
}

export function useRejectUser() {
  return cpTrpcReact.pendingUsers.reject.useMutation();
}

export function usePlatformOrganizationSearch(
  query: string,
  options: { enabled?: boolean; refetchOnWindowFocus?: boolean } = {}
) {
  return cpTrpcReact.platform.searchOrganizations.useQuery({ query }, options);
}

export function usePlatformOrganizationDeletionPreview(
  organizationId: string | null,
  options: { enabled?: boolean; refetchOnWindowFocus?: boolean } = {}
) {
  return cpTrpcReact.platform.previewOrganizationDeletion.useQuery(
    { organizationId: organizationId ?? '' },
    { ...options, enabled: Boolean(organizationId) && options.enabled !== false }
  );
}

export function usePlatformExportOrganization() {
  return cpTrpcReact.platform.exportOrganization.useMutation();
}

export function usePlatformDeleteOrganization() {
  return cpTrpcReact.platform.deleteOrganization.useMutation();
}

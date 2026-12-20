import { QueryClient, queryOptions } from '@tanstack/react-query';
import type { Branch, Membership } from '@/types/business';
import { api } from './api-client';

export type BranchSelection = { tenantId: string; branchId: string };
export type WorkspaceUser = {
  counterOnly?: boolean;
  id: string; name: string; email?: string; phone?: string; hasPassword?: boolean; staffMode?: BranchSelection; selectedBranch?: BranchSelection;
};

export const workspaceTenants = (staffBranchId?: string) => queryOptions({
  queryKey: ['tenants', staffBranchId ?? 'management'], queryFn: () => api<Membership[]>('/tenants'), staleTime: 10000,
});

export const workspaceBranches = (tenantId: string | undefined, staffMode = false) => queryOptions({
  queryKey: ['branches', tenantId, staffMode], queryFn: () => api<Branch[]>(`/tenants/${tenantId}/branches`), staleTime: 10000,
});

export function workspaceQueries() {
  const local = process.env.NEXT_PUBLIC_JUEE_LOCAL_DESKTOP === 'true';
  return new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: local ? 'always' : 'online' } } });
}

type PreparedWorkspace = { client: QueryClient; user: WorkspaceUser; expiresAt: number };
let preparedWorkspace: PreparedWorkspace | undefined;

export async function prepareWorkspace() {
  const client = workspaceQueries();
  const [user, tenants] = await Promise.all([api<WorkspaceUser>('/auth/me'), client.fetchQuery(workspaceTenants())]);
  const staffBranch = user.staffMode?.branchId;
  if (staffBranch) client.setQueryData(workspaceTenants(staffBranch).queryKey, tenants);
  const tenantId = user.staffMode?.tenantId ?? user.selectedBranch?.tenantId ??
    tenants.find(item => item.role === 'OWNER' || item.role === 'MANAGER')?.tenant.id ?? tenants[0]?.tenant.id;
  if (tenantId) await client.fetchQuery(workspaceBranches(tenantId, !!staffBranch));
  preparedWorkspace = { client, user, expiresAt: Date.now() + 30000 };
}

export function readPreparedWorkspace() {
  return preparedWorkspace && preparedWorkspace.expiresAt > Date.now() ? preparedWorkspace : undefined;
}

export function releasePreparedWorkspace(workspace: PreparedWorkspace) {
  if (preparedWorkspace === workspace) preparedWorkspace = undefined;
}

import type { Session } from '@supabase/supabase-js';
import type {
  ProfileRow,
  RoleDefinitionRow,
  StaffProfileRow,
  WorkspaceRow,
} from '../types/database';
import type { WorkspaceMembership } from '../types/domain';
import { getSupabaseClient } from '../lib/supabase';
import { normalizePermissions } from '../utils/permissions';

export async function signInWithPassword(email: string, password: string): Promise<Session> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) {
    throw error;
  }
  if (!data.session) {
    throw new Error('Authentication succeeded without an active session.');
  }
  return data.session;
}

export async function signOutSession(): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw error;
  }
}

export async function getCurrentSession(): Promise<Session | null> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    throw error;
  }
  return data.session ?? null;
}

export async function fetchUserContext(userId: string): Promise<{
  profile: ProfileRow | null;
  memberships: WorkspaceMembership[];
}> {
  const supabase = getSupabaseClient();

  const [profileRes, workspacesRes, staffRes, rolesRes] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
    supabase.from('workspaces').select('*').is('deleted_at', null).order('name', { ascending: true }),
    supabase
      .from('staff_profiles')
      .select('*')
      .eq('profile_id', userId)
      .eq('employment_status', 'active')
      .is('deleted_at', null),
    supabase.from('role_definitions').select('*').is('deleted_at', null),
  ]);

  if (profileRes.error) throw profileRes.error;
  if (workspacesRes.error) throw workspacesRes.error;
  if (staffRes.error) throw staffRes.error;
  if (rolesRes.error) throw rolesRes.error;

  const workspaces = (workspacesRes.data ?? []) as WorkspaceRow[];
  const staffProfiles = (staffRes.data ?? []) as StaffProfileRow[];
  const roles = (rolesRes.data ?? []) as RoleDefinitionRow[];

  const workspaceMap = new Map(workspaces.map((w) => [w.id, w]));
  const roleMap = new Map(roles.map((r) => [`${r.workspace_id}:${r.id}`, r]));

  const memberships: WorkspaceMembership[] = [];
  for (const sp of staffProfiles) {
    const workspace = workspaceMap.get(sp.workspace_id);
    const roleDefinition = roleMap.get(`${sp.workspace_id}:${sp.role_definition_id}`);
    if (!workspace || !roleDefinition) continue;

    memberships.push({
      workspace,
      staffProfile: sp,
      roleDefinition,
      permissions: normalizePermissions(roleDefinition.permissions),
    });
  }

  memberships.sort((a, b) => a.workspace.name.localeCompare(b.workspace.name));

  return {
    profile: (profileRes.data as ProfileRow | null) ?? null,
    memberships,
  };
}

export async function updateOwnProfile(params: {
  fullName: string;
  defaultWorkspaceId: string | null;
}): Promise<ProfileRow> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('update_own_profile', {
    p_full_name: params.fullName,
    p_default_workspace_id: params.defaultWorkspaceId,
  });
  if (error) {
    throw error;
  }
  const result = data as { status: string; record: ProfileRow };
  return result.record;
}

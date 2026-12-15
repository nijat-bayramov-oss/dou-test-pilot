import { supabase } from './supabase';
import type {
  GroupInvite,
  GroupMember,
  GroupOverview,
  ImportInvitesResult,
  MemberRecord,
  MyRequest,
  PendingRequest,
  Role,
  SystemState,
} from './types';

/**
 * Ошибки из Postgres приходят с русским текстом (мы сами его формируем
 * в RPC), поэтому достаточно отрезать служебные префиксы.
 */
function normalizeError(message: string): string {
  return message.replace(/^ERROR:\s*/i, '').trim();
}

export async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    throw new Error(normalizeError(error.message));
  }
  return data as T;
}

export const api = {
  systemState: () => rpc<SystemState[]>('system_state'),
  claimOwner: () => rpc<null>('claim_owner'),

  groupsOverview: () => rpc<GroupOverview[]>('groups_overview'),
  createGroup: (name: string) => rpc<string>('create_group', { p_name: name }),
  joinGroup: (groupId: string) => rpc<null>('join_group', { p_group_id: groupId }),

  myRequests: () => rpc<MyRequest[]>('my_requests'),
  requestGroup: (name: string) => rpc<string>('request_group', { p_name: name }),
  withdrawRequest: (id: string) => rpc<null>('withdraw_request', { p_request_id: id }),

  pendingRequests: () => rpc<PendingRequest[]>('pending_requests'),
  reviewRequest: (id: string, approve: boolean) =>
    rpc<null>('review_group_request', { p_request_id: id, p_approve: approve }),

  groupMembers: (groupId: string) =>
    rpc<GroupMember[]>('group_members_list', { p_group_id: groupId }),

  removeGroupMember: (groupId: string, userId: string) =>
    rpc<null>('group_member_remove', { p_group_id: groupId, p_user_id: userId }),

  restoreGroupMember: (groupId: string, userId: string) =>
    rpc<null>('group_member_restore', { p_group_id: groupId, p_user_id: userId }),

  groupInvites: (groupId: string) =>
    rpc<GroupInvite[]>('group_invites_list', { p_group_id: groupId }),

  importInvites: (groupId: string, students: { email: string; full_name: string }[]) =>
    rpc<ImportInvitesResult>('import_group_invites', {
      p_group_id: groupId,
      p_students: students,
    }),

  deleteInvite: (inviteId: string) =>
    rpc<null>('group_invite_delete', { p_invite_id: inviteId }),

  claimInvites: () => rpc<number>('claim_group_invites'),

  membersList: () => rpc<MemberRecord[]>('members_list'),
  setRole: (userId: string, role: Role) =>
    rpc<null>('set_member_role', { p_user_id: userId, p_role: role }),

  updateProfile: async (fullName: string) => {
    const { data } = await supabase.auth.getUser();
    const userId = data.user?.id;
    if (!userId) throw new Error('Требуется вход');

    const { error } = await supabase
      .from('profiles')
      .update({ full_name: fullName, updated_at: new Date().toISOString() })
      .eq('id', userId);

    if (error) throw new Error(normalizeError(error.message));
  },
};

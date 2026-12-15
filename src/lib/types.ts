export type Role = 'owner' | 'admin' | 'teacher' | 'student';
export type GroupStatus = 'active' | 'archived';
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type MembershipStatus = 'active' | 'removed';

export interface Identity {
  userId: string;
  email: string;
  fullName: string;
  role: Role;
}

export interface GroupOverview {
  id: string;
  name: string;
  status: GroupStatus;
  members_count: number;
  is_member: boolean;
  is_owner: boolean;
  has_pending: boolean;
}

export interface PendingRequest {
  id: string;
  proposed_name: string;
  target_group_id: string | null;
  created_at: string;
  student_id: string;
  student_name: string | null;
  student_email: string | null;
}

export interface MyRequest {
  id: string;
  proposed_name: string;
  target_group_id: string | null;
  status: RequestStatus;
  created_at: string;
  reviewed_at: string | null;
}

export interface GroupMember {
  user_id: string;
  full_name: string | null;
  email: string | null;
  joined_at: string;
  status: MembershipStatus;
  is_owner: boolean;
}

export interface GroupInvite {
  id: string;
  email: string;
  full_name: string;
  created_at: string;
}

export interface ImportInvitesResult {
  added: number;
  invited: number;
}

export interface MemberRecord {
  user_id: string;
  full_name: string | null;
  email: string | null;
  role: Role;
  created_at: string;
}

export interface SystemState {
  has_owner: boolean;
  user_role: Role | null;
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Владелец',
  admin: 'Администратор',
  teacher: 'Преподаватель',
  student: 'Учащийся',
};

export const STATUS_LABELS: Record<RequestStatus, string> = {
  pending: 'На рассмотрении',
  approved: 'Одобрена',
  rejected: 'Отклонена',
  withdrawn: 'Отозвана',
};

export function isStaff(role: Role): boolean {
  return role === 'owner' || role === 'admin' || role === 'teacher';
}

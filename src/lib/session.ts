import { supabase } from './supabase';
import type { Identity, Role } from './types';

export async function loadIdentity(): Promise<Identity | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) return null;

  const [{ data: profile }, { data: member }] = await Promise.all([
    supabase.from('profiles').select('full_name, email').eq('id', session.user.id).maybeSingle(),
    supabase.from('members').select('role').eq('user_id', session.user.id).maybeSingle(),
  ]);

  return {
    userId: session.user.id,
    email: session.user.email ?? profile?.email ?? '',
    fullName: profile?.full_name ?? '',
    role: (member?.role as Role | undefined) ?? 'student',
  };
}

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(translateAuthError(error.message));
}

export async function signUp(email: string, password: string, fullName: string): Promise<boolean> {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName } },
  });

  if (error) throw new Error(translateAuthError(error.message));

  // Если в проекте включено подтверждение email — сессии ещё нет.
  return Boolean(data.session);
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut();
}

function translateAuthError(message: string): string {
  // Supabase отклоняет служебные домены (example.com, test.com и подобные),
  // зарезервированные для документации. Сообщение по умолчанию не объясняет причину.
  const invalidEmail = message.match(/Email address "([^"]+)" is invalid/i);
  if (invalidEmail) {
    return `Supabase не принимает адрес ${invalidEmail[1]}: служебные домены вроде example.com запрещены. Укажите обычный домен, например mail.ru или yandex.ru.`;
  }

  const map: Record<string, string> = {
    'invalid login credentials': 'Неверный email или пароль',
    'email not confirmed': 'Email не подтверждён. Проверьте почту.',
    'user already registered': 'Пользователь с таким email уже зарегистрирован',
    'password should be at least 6 characters':
      'Пароль должен содержать не меньше 6 символов',
    'unable to validate email address: invalid format': 'Некорректный email',
    'email rate limit exceeded':
      'Лимит писем встроенной почты Supabase исчерпан (2–3 в час). Для пилота подтверждение email нужно выключить в Supabase, тогда письма не отправляются вовсе.',
  };
  return map[message.trim().toLowerCase()] ?? message;
}

/**
 * Публичная конфигурация проекта.
 *
 * Оба значения публичны: они попадают в браузерный бандл в любом случае.
 * Доступ к данным защищают RLS-политики и RPC-функции, а не секретность ключа.
 * Ключ `service_role` / `secret` здесь использовать нельзя никогда.
 */
export const SUPABASE_URL = 'https://lesijoerxjssioypsvbk.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_KvwRLYQht73UAack68JaHQ_ycl_dBwm';

export const APP_TITLE = 'DOU-test';
export const APP_SUBTITLE = 'Пилот 2.0';

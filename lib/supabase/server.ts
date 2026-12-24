import { createClient as createSupabaseClient } from '@supabase/supabase-js'

export function createServiceClient() {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: {
        // Next.js は Route Handler 内の fetch をデータキャッシュに載せることがあり、
        // booking_pages の設定（受付時間など）を変更しても古い値で枠が計算される
        // 原因になっていた（本番で確認済み）。DB への問い合わせは常にキャッシュしない。
        fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }),
      },
    }
  )
}

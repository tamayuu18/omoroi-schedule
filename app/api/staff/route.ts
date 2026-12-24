import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
import { createServiceClient } from '@/lib/supabase/server'

/** トークン類を落とし、接続済みかどうかのフラグだけを付けて返す */
function toPublicStaff(s: Record<string, unknown>) {
  const {
    google_access_token: _a,
    google_refresh_token: refresh,
    google_token_expiry: _e,
    google_channel_resource_id: _r,
    ...rest
  } = s
  return { ...rest, has_google_token: !!refresh }
}

export async function GET() {
  try {
    const supabase = createServiceClient()
    // Google のトークンは絶対に返さない（has_google_token で接続済みかだけ返す）
    const { data: staff, error } = await supabase
      .from('staff')
      .select('*')
      .order('created_at', { ascending: true })

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ staff: (staff ?? []).map(toPublicStaff) })
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createServiceClient()
    const { name, email } = await req.json()

    if (!name || !email) {
      return NextResponse.json({ error: 'name and email are required' }, { status: 400 })
    }

    const { data: staff, error } = await supabase
      .from('staff')
      .insert({ name, email })
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ staff: toPublicStaff(staff) })
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

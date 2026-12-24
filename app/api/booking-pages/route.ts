import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
import { createServiceClient } from '@/lib/supabase/server'

/**
 * 土日用の受付時間を正規化する。両方が数値のときだけ設定、それ以外は null（平日と同じ）。
 */
function normalizeWeekendHours(body: any): { weekend_start_hour: number | null; weekend_end_hour: number | null } {
  const s = body.weekend_start_hour
  const e = body.weekend_end_hour
  if (typeof s === 'number' && typeof e === 'number' && Number.isFinite(s) && Number.isFinite(e)) {
    return { weekend_start_hour: s, weekend_end_hour: e }
  }
  return { weekend_start_hour: null, weekend_end_hour: null }
}

/** weekend_* カラム未追加（マイグレーション 005 未適用）によるエラーか */
function isMissingWeekendColumn(error: { message?: string } | null): boolean {
  return !!error?.message && /weekend_(start|end)_hour/.test(error.message)
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createServiceClient()
    const { searchParams } = new URL(req.url)
    const slug = searchParams.get('slug')

    if (slug) {
      const { data: page, error } = await supabase
        .from('booking_pages')
        .select('*')
        .eq('slug', slug)
        .eq('is_active', true)
        .single()

      if (error || !page) {
        return NextResponse.json({ error: 'Page not found' }, { status: 404 })
      }
      return NextResponse.json({ page })
    }

    const { data: pages, error } = await supabase
      .from('booking_pages')
      .select('*, booking_page_staff(staff(id, name))')
      .order('created_at', { ascending: false })

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Flatten staff
    const pagesWithStaff = (pages ?? []).map((p: any) => ({
      ...p,
      staff: (p.booking_page_staff ?? []).map((bps: any) => bps.staff).filter(Boolean),
    }))

    return NextResponse.json({ pages: pagesWithStaff })
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createServiceClient()
    const body = await req.json()
    const { title, slug, description, duration_minutes, staffIds, buffer_minutes, available_start_hour, available_end_hour, min_notice_hours, available_days } = body

    if (!title || !slug) {
      return NextResponse.json({ error: 'title and slug are required' }, { status: 400 })
    }

    const base = {
      title,
      slug,
      description: description || null,
      duration_minutes: duration_minutes || 30,
      buffer_minutes: buffer_minutes ?? 15,
      available_start_hour: available_start_hour ?? 9,
      available_end_hour: available_end_hour ?? 18,
      min_notice_hours: min_notice_hours ?? 24,
      ...(Array.isArray(available_days) ? { available_days } : {}),
    }
    const weekend = normalizeWeekendHours(body)
    let warning: string | undefined

    let { data: page, error } = await supabase
      .from('booking_pages')
      .insert({ ...base, ...weekend })
      .select()
      .single()

    // マイグレーション未適用なら土日設定なしで作成し、警告を返す
    if (error && isMissingWeekendColumn(error)) {
      ;({ data: page, error } = await supabase.from('booking_pages').insert(base).select().single())
      warning = 'weekend_hours_not_saved'
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    if (staffIds && staffIds.length > 0) {
      await supabase.from('booking_page_staff').insert(
        staffIds.map((staffId: string) => ({ booking_page_id: page.id, staff_id: staffId }))
      )
    }

    return NextResponse.json({ page, ...(warning ? { warning } : {}) })
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

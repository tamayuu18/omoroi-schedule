import { NextRequest, NextResponse } from 'next/server'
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

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = createServiceClient()
    const body = await req.json()
    const { title, slug, description, duration_minutes, staffIds, buffer_minutes, available_start_hour, available_end_hour, min_notice_hours, available_days } = body
    const { id } = await params

    const base = {
      title,
      slug,
      description: description || null,
      duration_minutes,
      buffer_minutes: buffer_minutes ?? 15,
      available_start_hour: available_start_hour ?? 9,
      available_end_hour: available_end_hour ?? 18,
      min_notice_hours: min_notice_hours ?? 24,
      ...(Array.isArray(available_days) ? { available_days } : {}),
    }
    const weekend = normalizeWeekendHours(body)
    let warning: string | undefined

    let { error } = await supabase.from('booking_pages').update({ ...base, ...weekend }).eq('id', id)

    // マイグレーション未適用なら土日設定なしで保存し、警告を返す
    if (error && isMissingWeekendColumn(error)) {
      ;({ error } = await supabase.from('booking_pages').update(base).eq('id', id))
      warning = 'weekend_hours_not_saved'
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Update staff associations
    await supabase.from('booking_page_staff').delete().eq('booking_page_id', id)
    if (staffIds && staffIds.length > 0) {
      await supabase.from('booking_page_staff').insert(
        staffIds.map((staffId: string) => ({ booking_page_id: id, staff_id: staffId }))
      )
    }

    return NextResponse.json({ ok: true, ...(warning ? { warning } : {}) })
  } catch {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = createServiceClient()
    const { id } = await params
    const { error } = await supabase.from('booking_pages').delete().eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

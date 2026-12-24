import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
import { createServiceClient } from '@/lib/supabase/server'
import { getAvailableSlots, getAvailableSlotsForDates } from '@/lib/google-calendar'
import { addDaysStr, dayOfWeek, isDateStr, todayJst } from '@/lib/jst'
import { getHoursForDate, getWeekdayHours } from '@/lib/booking-hours'

// from〜to でまとめて取得できる最大日数（1カ月表示 + 前後余白）
const MAX_RANGE_DAYS = 62

/**
 * GET /api/availability?pageId=...&date=YYYY-MM-DD
 *   → その日の空き枠一覧 { slots: [...] }
 * GET /api/availability?pageId=...&from=YYYY-MM-DD&to=YYYY-MM-DD
 *   → 期間内で空き枠が 1 つ以上ある日付と、日付ごとの空き枠
 *     { dates: ['YYYY-MM-DD', ...], slotsByDate: { 'YYYY-MM-DD': [...] } }
 *     （受付曜日外・過去・受付期間外の日は最初から除外される）
 *
 * pageId の代わりに slug=... でも指定できる（予約ページの読み込みと並行して叩くため）。
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const pageId = searchParams.get('pageId')
  const slug = searchParams.get('slug')
  const dateStr = searchParams.get('date')
  const fromStr = searchParams.get('from')
  const toStr = searchParams.get('to')

  if ((!pageId && !slug) || (!dateStr && !(fromStr && toStr))) {
    return NextResponse.json({ error: 'pageId (or slug) and date (or from/to) are required' }, { status: 400 })
  }
  for (const d of [dateStr, fromStr, toStr]) {
    if (d && !isDateStr(d)) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
    }
  }

  try {
    const supabase = createServiceClient()

    // Fetch booking page with staff
    const { data: page, error: pageError } = await supabase
      .from('booking_pages')
      .select('*, booking_page_staff(staff(*))')
      .eq(pageId ? 'id' : 'slug', pageId ?? slug)
      .single()

    if (pageError || !page) {
      return NextResponse.json({ error: 'Booking page not found' }, { status: 404 })
    }

    const staffList = (page.booking_page_staff ?? [])
      .map((bps: any) => bps.staff)
      .filter(Boolean)
      .filter((s: any) => s.is_active)

    const options = {
      durationMinutes: page.duration_minutes,
      bufferMinutes: page.buffer_minutes ?? 15,
      ...getWeekdayHours(page),
      // 土日は別の受付時間（未設定なら平日と同じ）
      hoursForDate: (d: string) => getHoursForDate(page, d),
      minNoticeHours: page.min_notice_hours ?? 24,
      adminStaffId: process.env.ADMIN_STAFF_ID,
    }
    const availableDays: number[] = Array.isArray(page.available_days) ? page.available_days : [1, 2, 3, 4, 5]
    const today = todayJst()
    const lastBookable = addDaysStr(today, page.max_days_ahead ?? 30)

    // --- 期間指定: 空きのある日付一覧 ---
    if (fromStr && toStr) {
      if (toStr < fromStr) {
        return NextResponse.json({ error: 'to must be after from' }, { status: 400 })
      }
      // 受付期間（今日〜max_days_ahead）と交差させ、上限日数でクリップする
      const start = fromStr < today ? today : fromStr
      let end = toStr > lastBookable ? lastBookable : toStr
      const maxEnd = addDaysStr(start, MAX_RANGE_DAYS - 1)
      if (end > maxEnd) end = maxEnd

      const candidates: string[] = []
      for (let d = start; d <= end; d = addDaysStr(d, 1)) {
        // 受付曜日外は Google Calendar を見るまでもなく除外
        if (availableDays.includes(dayOfWeek(d))) candidates.push(d)
      }

      const byDate = await getAvailableSlotsForDates(staffList, candidates, options)
      const dates = candidates.filter((d) => (byDate[d]?.length ?? 0) > 0)
      // 日付クリック時に再度 Google Calendar を見に行かなくて済むよう、枠もまとめて返す
      const slotsByDate: Record<string, Array<{ time: string; staffId: string; staffName: string }>> = {}
      for (const d of dates) {
        slotsByDate[d] = byDate[d].map((s) => ({ time: s.time.toISOString(), staffId: s.staffId, staffName: s.staffName }))
      }
      return NextResponse.json({ dates, slotsByDate })
    }

    // --- 単日: 空き枠一覧 ---
    const day = dateStr!
    if (day < today || day > lastBookable || !availableDays.includes(dayOfWeek(day))) {
      return NextResponse.json({ slots: [] })
    }

    const slots = await getAvailableSlots(staffList, day, options)

    return NextResponse.json({
      slots: slots.map((s) => ({
        time: s.time.toISOString(),
        staffId: s.staffId,
        staffName: s.staffName,
      })),
    })
  } catch (error) {
    console.error('Availability error:', error)
    return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 })
  }
}

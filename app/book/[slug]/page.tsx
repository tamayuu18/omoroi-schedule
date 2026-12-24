'use client'

import { useCallback, useEffect, useState } from 'react'
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, isBefore, startOfDay, addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { ja } from 'date-fns/locale'

// 表示はすべて日本時間に固定する（閲覧者の端末タイムゾーンに左右されない）
const JST = 'Asia/Tokyo'
// 月ごとの空き状況をクライアント側で保持する時間。この間は月の行き来や日付クリックで再取得しない
const MONTH_CACHE_MS = 2 * 60 * 1000
const fmtJst = (iso: string, pattern: string) => formatInTimeZone(new Date(iso), JST, pattern, { locale: ja })
import { useRouter } from 'next/navigation'

interface BookingPage {
  id: string
  title: string
  description: string | null
  duration_minutes: number
  max_days_ahead: number
  available_days: number[]
  available_start_hour: number
  available_end_hour: number
  weekend_start_hour?: number | null
  weekend_end_hour?: number | null
  min_notice_hours: number
}

interface TimeSlot {
  time: string
  staffId: string
  staffName: string
}

export default function BookPage({ params }: { params: { slug: string } }) {
  const router = useRouter()
  const [page, setPage] = useState<BookingPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [currentMonth, setCurrentMonth] = useState(new Date())
  const [selectedDate, setSelectedDate] = useState<Date | null>(null)
  const [slots, setSlots] = useState<TimeSlot[]>([])
  const [slotsLoading, setSlotsLoading] = useState(false)
  const [selectedSlot, setSelectedSlot] = useState<TimeSlot | null>(null)
  const [form, setForm] = useState({ name: '', email: '', phone: '', note: '' })
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [step, setStep] = useState<'calendar' | 'slots' | 'form'>('calendar')
  // 月ごとの空き状況（キー: 'yyyy-MM'）。空き枠のある日付と日付ごとの枠を保持し、
  // 一定時間はキャッシュして月の行き来や日付クリックで再取得しないようにする
  type MonthAvailability = { dates: string[]; slotsByDate: Record<string, TimeSlot[]>; fetchedAt: number }
  const [monthAvail, setMonthAvail] = useState<Record<string, MonthAvailability>>({})
  const [monthLoading, setMonthLoading] = useState(false)
  const [monthError, setMonthError] = useState(false)

  useEffect(() => {
    // 予約ページ情報と今月の空き状況は互いに依存しないので同時に取得する
    // （空き状況は Google Calendar 参照を伴い時間がかかるため、先に投げておく）
    const month = new Date()
    const from = format(startOfMonth(month), 'yyyy-MM-dd')
    const to = format(endOfMonth(month), 'yyyy-MM-dd')
    const key = format(month, 'yyyy-MM')
    setMonthLoading(true)
    fetch(`/api/availability?slug=${params.slug}&from=${from}&to=${to}`)
      .then(async (r) => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? 'failed')
        setMonthAvail((prev) => ({ ...prev, [key]: { dates: d.dates ?? [], slotsByDate: d.slotsByDate ?? {}, fetchedAt: Date.now() } }))
      })
      .catch(() => setMonthError(true))
      .finally(() => setMonthLoading(false))

    fetch(`/api/booking-pages?slug=${params.slug}`)
      .then((r) => r.json())
      .then((d) => {
        setPage(d.page)
        setLoading(false)
      })
  }, [params.slug])

  const monthKey = format(currentMonth, 'yyyy-MM')

  // 表示中の月の空き状況（空き枠が 1 つ以上ある日付）を取得する
  const loadMonth = useCallback(
    async (pageId: string, month: Date, force = false) => {
      const key = format(month, 'yyyy-MM')
      const cached = monthAvail[key]
      if (!force && cached && Date.now() - cached.fetchedAt < MONTH_CACHE_MS) return
      setMonthLoading(true)
      setMonthError(false)
      try {
        const from = format(startOfMonth(month), 'yyyy-MM-dd')
        const to = format(endOfMonth(month), 'yyyy-MM-dd')
        const res = await fetch(`/api/availability?pageId=${pageId}&from=${from}&to=${to}`)
        const data = await res.json()
        if (!res.ok) throw new Error(data.error ?? 'failed')
        setMonthAvail((prev) => ({
          ...prev,
          [key]: { dates: data.dates ?? [], slotsByDate: data.slotsByDate ?? {}, fetchedAt: Date.now() },
        }))
      } catch {
        setMonthError(true)
      } finally {
        setMonthLoading(false)
      }
    },
    [monthAvail]
  )

  useEffect(() => {
    // 初回表示の今月分はマウント時に取得済み。月を移動したときだけここで取得する
    if (page && !monthLoading) loadMonth(page.id, currentMonth)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, currentMonth])

  // ある日の枠一覧が確定したら、月キャッシュにも反映する（0 件ならその日を選択不可に）
  function updateDaySlots(dateStr: string, daySlots: TimeSlot[]) {
    const key = dateStr.slice(0, 7)
    setMonthAvail((prev) => {
      const m = prev[key]
      if (!m) return prev
      const dates = daySlots.length > 0 ? (m.dates.includes(dateStr) ? m.dates : [...m.dates, dateStr].sort()) : m.dates.filter((d) => d !== dateStr)
      return { ...prev, [key]: { ...m, dates, slotsByDate: { ...m.slotsByDate, [dateStr]: daySlots } } }
    })
  }

  // サーバーから最新の枠を取り直す（予約失敗時など、空き状況が変わった可能性があるとき用）
  async function fetchDaySlots(dateStr: string): Promise<TimeSlot[]> {
    const res = await fetch(`/api/availability?pageId=${page!.id}&date=${dateStr}`)
    const data = await res.json()
    const daySlots: TimeSlot[] = res.ok ? data.slots ?? [] : []
    updateDaySlots(dateStr, daySlots)
    return daySlots
  }

  async function handleDayClick(day: Date) {
    setSelectedDate(day)
    setSelectedSlot(null)
    setSubmitError(null)
    setStep('slots')
    const dateStr = format(day, 'yyyy-MM-dd')
    // 月の空き状況を取得した時点の枠を持っているので、通常はサーバーに問い合わせずに即表示する
    const cached = monthAvail[dateStr.slice(0, 7)]?.slotsByDate[dateStr]
    if (cached) {
      setSlots(cached)
      return
    }
    setSlotsLoading(true)
    setSlots(await fetchDaySlots(dateStr))
    setSlotsLoading(false)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pageId: page!.id,
          slotTime: selectedSlot!.time,
          staffId: selectedSlot!.staffId,
          name: form.name,
          email: form.email,
          phone: form.phone,
          note: form.note,
        }),
      })
      const data = await res.json()
      if (res.ok) {
        const searchParams = new URLSearchParams({
          name: form.name,
          time: selectedSlot!.time,
          meet: data.booking?.google_meet_link ?? '',
          id: data.booking?.id ?? '',
          token: data.booking?.cancellation_token ?? '',
        })
        router.push(`/book/${params.slug}/confirmed?${searchParams.toString()}`)
      } else {
        // 確定時の検証エラー（枠が埋まった・ブロックされた・リードタイム不足など）
        setSubmitError(data.error ?? '予約できませんでした。時間を選び直してください。')
        // 空き状況が変わっている可能性があるため、選択中の日付を再取得
        if (selectedDate) {
          setSlots(await fetchDaySlots(format(selectedDate, 'yyyy-MM-dd')))
        }
        setSelectedSlot(null)
        setStep('slots')
      }
    } catch {
      setSubmitError('通信エラーが発生しました。もう一度お試しください。')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-gray-500">読み込み中...</p>
      </div>
    )
  }

  if (!page) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-gray-500">予約ページが見つかりません</p>
      </div>
    )
  }

  const today = startOfDay(new Date())
  const maxDate = addDays(today, page.max_days_ahead)
  // 最小リードタイム（例: 24時間後）より前の日は、その日の終わりでも予約不可なら丸ごと無効化
  const minNoticeHours = page.min_notice_hours ?? 24
  const earliestBookable = new Date(Date.now() + minNoticeHours * 60 * 60 * 1000)
  const days = eachDayOfInterval({ start: startOfMonth(currentMonth), end: endOfMonth(currentMonth) })
  const startDow = startOfMonth(currentMonth).getDay()

  const amSlots = slots.filter((s) => Number(fmtJst(s.time, 'H')) < 12)
  const pmSlots = slots.filter((s) => Number(fmtJst(s.time, 'H')) >= 12)
  const availableDates = monthAvail[monthKey]?.dates

  return (
    <div className="min-h-screen bg-gray-50 py-8 px-4">
      <div className="max-w-2xl mx-auto">
        <div className="bg-white rounded-2xl shadow-sm border p-6 mb-6">
          <h1 className="text-2xl font-bold text-gray-900">{page.title}</h1>
          {page.description && <p className="text-gray-500 mt-2">{page.description}</p>}
          <p className="text-sm text-indigo-600 mt-2">{page.duration_minutes}分の面接</p>
          <p className="text-xs text-gray-400 mt-1">
            受付時間:{' '}
            {page.weekend_start_hour != null && page.weekend_end_hour != null
              ? `平日 ${page.available_start_hour ?? 9}:00〜${page.available_end_hour ?? 18}:00 / 土日 ${page.weekend_start_hour}:00〜${page.weekend_end_hour}:00`
              : `${page.available_start_hour ?? 9}:00〜${page.available_end_hour ?? 18}:00`}
            （日本時間）
          </p>
        </div>

        {/* Calendar */}
        <div className="bg-white rounded-2xl shadow-sm border p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <button
              onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1))}
              className="p-2 hover:bg-gray-100 rounded-lg"
            >
              ←
            </button>
            <h2 className="text-lg font-semibold text-gray-900">
              {format(currentMonth, 'yyyy年M月', { locale: ja })}
            </h2>
            <button
              onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1))}
              className="p-2 hover:bg-gray-100 rounded-lg"
            >
              →
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 mb-2">
            {['日', '月', '火', '水', '木', '金', '土'].map((d) => (
              <div key={d} className="text-center text-xs font-medium text-gray-400 py-1">{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: startDow }).map((_, i) => <div key={i} />)}
            {days.map((day) => {
              // その日の終わり(翌0時)が earliestBookable より前なら、その日は予約不可
              const endOfDay = addDays(startOfDay(day), 1)
              const tooSoon = isBefore(endOfDay, earliestBookable)
              const dateStr = format(day, 'yyyy-MM-dd')
              const outOfRange = isBefore(day, today) || tooSoon || isBefore(maxDate, day) || !page.available_days.includes(day.getDay())
              // 空き状況の取得が終わるまでは選択不可。取得後は空き枠のある日だけ選択可
              const hasAvailability = availableDates ? availableDates.includes(dateStr) : false
              const isDisabled = outOfRange || !hasAvailability
              const isSelected = selectedDate ? isSameDay(day, selectedDate) : false
              return (
                <button
                  key={dateStr}
                  onClick={() => !isDisabled && handleDayClick(day)}
                  disabled={isDisabled}
                  aria-label={`${format(day, 'M月d日')}${isDisabled ? '（予約不可）' : '（予約可）'}`}
                  className={`
                    aspect-square flex items-center justify-center rounded-lg text-sm font-medium transition-colors
                    ${isDisabled ? 'text-gray-300 cursor-not-allowed' : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 cursor-pointer'}
                    ${isSelected ? 'bg-indigo-600 text-white hover:bg-indigo-600' : ''}
                  `}
                >
                  {day.getDate()}
                </button>
              )
            })}
          </div>
          <div className="mt-3 text-xs text-gray-400 min-h-[1rem]">
            {monthLoading ? (
              <span>空き状況を確認中...</span>
            ) : monthError ? (
              <span className="text-red-600">
                空き状況を取得できませんでした。{' '}
                <button type="button" onClick={() => page && loadMonth(page.id, currentMonth, true)} className="underline">
                  再読み込み
                </button>
              </span>
            ) : availableDates && availableDates.length === 0 ? (
              <span>この月に予約可能な日はありません。別の月をご確認ください。</span>
            ) : (
              <span>色付きの日付が予約可能です（日本時間）。</span>
            )}
          </div>
        </div>

        {/* Time Slots */}
        {step !== 'calendar' && selectedDate && (
          <div className="bg-white rounded-2xl shadow-sm border p-6 mb-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-4">
              {format(selectedDate, 'M月d日(E)', { locale: ja })}の空き時間
              <span className="text-xs font-normal text-gray-400 ml-2">日本時間</span>
            </h2>
            {submitError && (
              <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4">
                {submitError}
              </p>
            )}
            {slotsLoading ? (
              <p className="text-gray-500 text-sm">読み込み中...</p>
            ) : slots.length === 0 ? (
              <p className="text-gray-500 text-sm">この日は空き時間がありません</p>
            ) : (
              <div className="space-y-4">
                {amSlots.length > 0 && (
                  <div>
                    <h3 className="text-sm font-medium text-gray-500 mb-2">午前</h3>
                    <div className="grid grid-cols-3 gap-2">
                      {amSlots.map((slot) => (
                        <button
                          key={slot.time}
                          onClick={() => { setSelectedSlot(slot); setSubmitError(null); setStep('form') }}
                          className={`py-2 px-3 rounded-lg text-sm font-medium border transition-colors ${
                            selectedSlot?.time === slot.time
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'border-gray-200 hover:border-indigo-400 hover:text-indigo-600'
                          }`}
                        >
                          {fmtJst(slot.time, 'HH:mm')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {pmSlots.length > 0 && (
                  <div>
                    <h3 className="text-sm font-medium text-gray-500 mb-2">午後</h3>
                    <div className="grid grid-cols-3 gap-2">
                      {pmSlots.map((slot) => (
                        <button
                          key={slot.time}
                          onClick={() => { setSelectedSlot(slot); setSubmitError(null); setStep('form') }}
                          className={`py-2 px-3 rounded-lg text-sm font-medium border transition-colors ${
                            selectedSlot?.time === slot.time
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'border-gray-200 hover:border-indigo-400 hover:text-indigo-600'
                          }`}
                        >
                          {fmtJst(slot.time, 'HH:mm')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Booking Form */}
        {step === 'form' && selectedSlot && (
          <div className="bg-white rounded-2xl shadow-sm border p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-1">予約情報を入力</h2>
            <p className="text-sm text-indigo-600 mb-4">
              {fmtJst(selectedSlot.time, 'M月d日(E) HH:mm')} 〜 (担当: {selectedSlot.staffName})
            </p>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">お名前 <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">メールアドレス <span className="text-red-500">*</span></label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  required
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">電話番号</label>
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">備考</label>
                <textarea
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  rows={3}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              {submitError && (
                <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {submitError}
                </p>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="w-full bg-indigo-600 text-white py-3 rounded-lg font-medium hover:bg-indigo-700 disabled:opacity-50 transition-colors"
              >
                {submitting ? '予約中...' : '予約を確定する'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}

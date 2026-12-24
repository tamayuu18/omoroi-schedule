'use client'

import { useEffect, useState } from 'react'

interface Staff {
  id: string
  name: string
}

interface BookingPage {
  id: string
  slug: string
  title: string
  description: string | null
  duration_minutes: number
  buffer_minutes: number
  available_start_hour: number
  available_end_hour: number
  weekend_start_hour?: number | null
  weekend_end_hour?: number | null
  min_notice_hours: number
  available_days: number[]
  is_active: boolean
  staff?: Staff[]
}

const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']
// 受付時間の選択肢（0:00〜24:00、1 時間刻み）
const HOUR_OPTIONS = Array.from({ length: 25 }, (_, h) => h)

function formatDays(days: number[] | null | undefined): string {
  if (!days || days.length === 0) return '受付曜日なし'
  return days.map((d) => WEEKDAY_LABELS[d]).join('・')
}

function formatHours(page: BookingPage): string {
  const weekday = `${page.available_start_hour ?? 9}:00〜${page.available_end_hour ?? 18}:00`
  if (page.weekend_start_hour != null && page.weekend_end_hour != null) {
    return `平日 ${weekday} / 土日 ${page.weekend_start_hour}:00〜${page.weekend_end_hour}:00`
  }
  return weekday
}

const EMPTY_FORM = {
  title: '',
  slug: '',
  description: '',
  duration_minutes: 30,
  buffer_minutes: 15,
  available_start_hour: 9,
  available_end_hour: 18,
  // 土日を平日と別の受付時間にするか。false なら土日も平日と同じ時間
  weekend_enabled: false,
  weekend_start_hour: 10,
  weekend_end_hour: 15,
  min_notice_hours: 24,
  available_days: [1, 2, 3, 4, 5],
  staffIds: [] as string[],
}

export default function PagesPage() {
  const [pages, setPages] = useState<BookingPage[]>([])
  const [allStaff, setAllStaff] = useState<Staff[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [copied, setCopied] = useState<string | null>(null)

  async function loadData() {
    const [pagesRes, staffRes] = await Promise.all([
      fetch('/api/booking-pages'),
      fetch('/api/staff'),
    ])
    const pagesData = await pagesRes.json()
    const staffData = await staffRes.json()
    setPages(pagesData.pages ?? [])
    setAllStaff(staffData.staff ?? [])
    setLoading(false)
  }

  useEffect(() => { loadData() }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const { weekend_enabled, ...rest } = form
    const payload = {
      ...rest,
      // 土日を別時間にしない場合は null を送って「平日と同じ」に戻す
      weekend_start_hour: weekend_enabled ? form.weekend_start_hour : null,
      weekend_end_hour: weekend_enabled ? form.weekend_end_hour : null,
    }
    const res = await fetch(editingId ? `/api/booking-pages/${editingId}` : '/api/booking-pages', {
      method: editingId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      alert(`保存に失敗しました: ${data.error ?? res.status}`)
      return
    }
    if (data.warning === 'weekend_hours_not_saved') {
      alert('土日の受付時間は保存されませんでした。データベースにマイグレーション 005_weekend_hours.sql を適用してください。')
    }
    setShowForm(false)
    setEditingId(null)
    setForm(EMPTY_FORM)
    await loadData()
  }

  function startEdit(page: BookingPage) {
    setForm({
      title: page.title,
      slug: page.slug,
      description: page.description ?? '',
      duration_minutes: page.duration_minutes,
      buffer_minutes: page.buffer_minutes ?? 15,
      available_start_hour: page.available_start_hour ?? 9,
      available_end_hour: page.available_end_hour ?? 18,
      weekend_enabled: page.weekend_start_hour != null && page.weekend_end_hour != null,
      weekend_start_hour: page.weekend_start_hour ?? 10,
      weekend_end_hour: page.weekend_end_hour ?? 15,
      min_notice_hours: page.min_notice_hours ?? 24,
      available_days: page.available_days ?? [1, 2, 3, 4, 5],
      staffIds: page.staff?.map((s) => s.id) ?? [],
    })
    setEditingId(page.id)
    setShowForm(true)
  }

  async function handleDelete(id: string) {
    if (!confirm('この予約ページを削除しますか？')) return
    await fetch(`/api/booking-pages/${id}`, { method: 'DELETE' })
    await loadData()
  }

  function copyUrl(slug: string) {
    navigator.clipboard.writeText(`${window.location.origin}/book/${slug}`)
    setCopied(slug)
    setTimeout(() => setCopied(null), 2000)
  }

  function cancelForm() {
    setShowForm(false)
    setEditingId(null)
    setForm(EMPTY_FORM)
  }

  return (
    <div className="p-8">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold text-gray-900">予約ページ設定</h1>
        {!showForm && (
          <button
            onClick={() => setShowForm(true)}
            className="bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-indigo-700"
          >
            新規作成
          </button>
        )}
      </div>

      {showForm && (
        <div className="bg-white rounded-xl border p-6 mb-8">
          <h2 className="text-lg font-semibold mb-4">{editingId ? '予約ページを編集' : '新しい予約ページを作成'}</h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">タイトル</label>
                <input
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  required
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="初回面接"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">スラッグ (URL)</label>
                <input
                  type="text"
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value })}
                  required
                  pattern="[a-z0-9-]+"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="first-interview"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">説明</label>
              <textarea
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                rows={2}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder="面接の詳細説明"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">面接時間 (分)</label>
              <select
                value={form.duration_minutes}
                onChange={(e) => setForm({ ...form, duration_minutes: Number(e.target.value) })}
                className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value={15}>15分</option>
                <option value={30}>30分</option>
                <option value={45}>45分</option>
                <option value={60}>60分</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">バッファ時間（分）</label>
              <select
                value={form.buffer_minutes}
                onChange={(e) => setForm({ ...form, buffer_minutes: Number(e.target.value) })}
                className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value={0}>0分</option>
                <option value={5}>5分</option>
                <option value={10}>10分</option>
                <option value={15}>15分</option>
                <option value={30}>30分</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">受付開始時間（平日）</label>
                <select
                  value={form.available_start_hour}
                  onChange={(e) => setForm({ ...form, available_start_hour: Number(e.target.value) })}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {HOUR_OPTIONS.filter((h) => h < 24).map((h) => (
                    <option key={h} value={h}>{h}:00</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">受付終了時間（平日）</label>
                <select
                  value={form.available_end_hour}
                  onChange={(e) => setForm({ ...form, available_end_hour: Number(e.target.value) })}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {HOUR_OPTIONS.filter((h) => h > 0).map((h) => (
                    <option key={h} value={h}>{h}:00</option>
                  ))}
                </select>
              </div>
            </div>
            {form.available_end_hour <= form.available_start_hour ? (
              <p className="text-xs text-red-600 -mt-2">受付終了時間は受付開始時間より後にしてください（このままでは空き枠が 1 つも表示されません）。</p>
            ) : (
              <p className="text-xs text-gray-400 -mt-2">
                日本時間 {form.available_start_hour}:00〜{form.available_end_hour}:00 の間で、{form.available_end_hour}:00 までに終わる枠のみ表示されます。
              </p>
            )}
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input
                  type="checkbox"
                  checked={form.weekend_enabled}
                  onChange={(e) => setForm({ ...form, weekend_enabled: e.target.checked })}
                  className="rounded"
                />
                土日は平日と別の受付時間にする
              </label>
              {form.weekend_enabled ? (
                <>
                  <div className="grid grid-cols-2 gap-4 mt-2">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">受付開始時間（土日）</label>
                      <select
                        value={form.weekend_start_hour}
                        onChange={(e) => setForm({ ...form, weekend_start_hour: Number(e.target.value) })}
                        className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        {HOUR_OPTIONS.filter((h) => h < 24).map((h) => (
                          <option key={h} value={h}>{h}:00</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">受付終了時間（土日）</label>
                      <select
                        value={form.weekend_end_hour}
                        onChange={(e) => setForm({ ...form, weekend_end_hour: Number(e.target.value) })}
                        className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        {HOUR_OPTIONS.filter((h) => h > 0).map((h) => (
                          <option key={h} value={h}>{h}:00</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {form.weekend_end_hour <= form.weekend_start_hour ? (
                    <p className="text-xs text-red-600 mt-1">土日の受付終了時間は受付開始時間より後にしてください。</p>
                  ) : (
                    <p className="text-xs text-gray-400 mt-1">
                      土曜・日曜は {form.weekend_start_hour}:00〜{form.weekend_end_hour}:00 で受け付けます（受付曜日で土・日を選んでいる場合のみ有効）。
                    </p>
                  )}
                </>
              ) : (
                <p className="text-xs text-gray-400 mt-1">チェックを外すと土日も平日と同じ受付時間になります。</p>
              )}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">予約受付の最小リードタイム（時間）</label>
              <input
                type="number"
                min={0}
                value={form.min_notice_hours}
                onChange={(e) => setForm({ ...form, min_notice_hours: Number(e.target.value) })}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <p className="text-xs text-gray-400 mt-1">今から指定時間後以降の枠のみ予約可能になります（例: 24 = 24時間後以降）。</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">受付曜日</label>
              <div className="flex flex-wrap gap-2">
                {WEEKDAY_LABELS.map((label, dow) => {
                  const checked = form.available_days.includes(dow)
                  return (
                    <button
                      key={dow}
                      type="button"
                      onClick={() =>
                        setForm({
                          ...form,
                          available_days: checked
                            ? form.available_days.filter((d) => d !== dow)
                            : [...form.available_days, dow].sort((a, b) => a - b),
                        })
                      }
                      className={`w-10 h-10 rounded-lg text-sm font-medium border transition-colors ${
                        checked
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'border-gray-200 text-gray-600 hover:border-indigo-400'
                      }`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              <p className="text-xs text-gray-400 mt-1">予約を受け付ける曜日を選択します（青＝受付可）。土日も予約可にする場合は土・日を選択。</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">担当スタッフ</label>
              <div className="space-y-2">
                {allStaff.map((s) => (
                  <label key={s.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.staffIds.includes(s.id)}
                      onChange={(e) => {
                        setForm({
                          ...form,
                          staffIds: e.target.checked
                            ? [...form.staffIds, s.id]
                            : form.staffIds.filter((id) => id !== s.id),
                        })
                      }}
                      className="rounded"
                    />
                    <span className="text-sm text-gray-700">{s.name}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex gap-3">
              <button
                type="submit"
                disabled={
                  form.available_end_hour <= form.available_start_hour ||
                  (form.weekend_enabled && form.weekend_end_hour <= form.weekend_start_hour)
                }
                className="bg-indigo-600 text-white px-6 py-2 rounded-lg text-sm hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {editingId ? '保存する' : '作成する'}
              </button>
              <button type="button" onClick={cancelForm} className="border px-6 py-2 rounded-lg text-sm hover:bg-gray-50">
                キャンセル
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="bg-white rounded-xl border">
        <div className="divide-y">
          {loading ? (
            <p className="p-6 text-gray-500 text-sm">読み込み中...</p>
          ) : pages.length === 0 ? (
            <p className="p-6 text-gray-500 text-sm">予約ページがありません</p>
          ) : (
            pages.map((page) => (
              <div key={page.id} className="p-4 flex items-center justify-between">
                <div>
                  <p className="font-medium text-gray-900">{page.title}</p>
                  <p className="text-sm text-gray-500">/book/{page.slug} · {page.duration_minutes}分</p>
                  <p className="text-xs text-gray-500 mt-1">
                    受付: {formatDays(page.available_days)} {formatHours(page)}（日本時間）
                  </p>
                  {page.staff && page.staff.length > 0 && (
                    <p className="text-xs text-gray-400 mt-1">
                      担当: {page.staff.map((s) => s.name).join(', ')}
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  <a
                    href={`/book/${page.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm border px-3 py-2 rounded-lg hover:bg-gray-50 text-gray-700"
                  >
                    プレビュー
                  </a>
                  <button
                    onClick={() => copyUrl(page.slug)}
                    className="text-sm border px-3 py-2 rounded-lg hover:bg-gray-50 text-gray-700"
                  >
                    {copied === page.slug ? 'コピー済み' : 'URLをコピー'}
                  </button>
                  <button
                    onClick={() => startEdit(page)}
                    className="text-sm border px-3 py-2 rounded-lg hover:bg-gray-50 text-gray-700"
                  >
                    編集
                  </button>
                  <button
                    onClick={() => handleDelete(page.id)}
                    className="text-sm border border-red-200 px-3 py-2 rounded-lg hover:bg-red-50 text-red-600"
                  >
                    削除
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

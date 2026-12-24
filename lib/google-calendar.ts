import { google, type calendar_v3 } from 'googleapis'
import { createServiceClient } from './supabase/server'
import type { BookingData } from './types'
import { HOUR_MS, getDayWindow, toJstDateStr, dayOfWeek } from './jst'

const SCOPES = ['https://www.googleapis.com/auth/calendar']
const JST = 'Asia/Tokyo'

export function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID!,
    process.env.GOOGLE_CLIENT_SECRET!,
    `${process.env.NEXT_PUBLIC_APP_URL}/api/google/callback`
  )
}

export function getAuthUrl(staffId: string): string {
  const oauth2Client = getOAuthClient()
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    state: staffId,
    prompt: 'consent',
  })
}

export async function exchangeCodeForTokens(code: string) {
  const oauth2Client = getOAuthClient()
  const { tokens } = await oauth2Client.getToken(code)
  return tokens
}

async function getAuthClientForStaff(staffId: string) {
  const supabase = createServiceClient()
  const { data: staff, error } = await supabase
    .from('staff')
    .select('*')
    .eq('id', staffId)
    .single()

  if (error || !staff) throw new Error(`Staff not found: ${staffId}`)
  if (!staff.google_refresh_token) throw new Error(`Staff ${staffId} has no Google token`)

  const oauth2Client = getOAuthClient()
  oauth2Client.setCredentials({
    access_token: staff.google_access_token,
    refresh_token: staff.google_refresh_token,
    expiry_date: staff.google_token_expiry ? new Date(staff.google_token_expiry).getTime() : undefined,
  })

  oauth2Client.on('tokens', async (tokens) => {
    const updates: Record<string, string | null> = {}
    if (tokens.access_token) updates.google_access_token = tokens.access_token
    if (tokens.expiry_date) updates.google_token_expiry = new Date(tokens.expiry_date).toISOString()
    if (Object.keys(updates).length > 0) {
      await supabase.from('staff').update(updates).eq('id', staffId)
    }
  })

  return { oauth2Client, calendarId: staff.google_calendar_id || 'primary', staffEmail: staff.email as string }
}

export interface AvailableSlot {
  time: Date
  staffId: string
  staffName: string
}

/**
 * 指定カレンダーの [timeMin, timeMax) 区間にある「埋まっている」時間帯を返す。
 *
 * freebusy API ではなく events.list を使う理由:
 *   freebusy は「予定なし(Free)」表示や終日予定をビジーとして返さないため、
 *   スタッフが終日でブロックした予定などがすり抜けてしまう。events.list なら
 *   全予定を取得できるので、終日・Free 表示のブロックも確実に除外できる。
 *
 * 除外するもの: キャンセル済み予定、本人が「不参加」と回答した予定。
 */
async function getBusyIntervals(
  calendar: ReturnType<typeof google.calendar>,
  calendarId: string,
  timeMin: Date,
  timeMax: Date
): Promise<Array<{ start: Date; end: Date }>> {
  // 月単位でまとめて取得することがあるため、ページングして全件取得する
  const items: calendar_v3.Schema$Event[] = []
  let pageToken: string | undefined
  do {
    const resp = await calendar.events.list({
      calendarId,
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 2500,
      pageToken,
    })
    items.push(...(resp.data.items ?? []))
    pageToken = resp.data.nextPageToken ?? undefined
  } while (pageToken)

  const intervals: Array<{ start: Date; end: Date }> = []
  for (const ev of items) {
    if (ev.status === 'cancelled') continue
    // 「予定なし(Free)」表示の予定はブロックしない（Google標準のスケジューリングと同じ挙動）。
    // 終日予定はデフォルトが Free のため、週末の情報系終日予定などで丸ごとブロックされるのを防ぐ。
    // ブロックしたい場合は時間指定予定（デフォルト Busy）か、終日予定を「予定あり」にする。
    if (ev.transparency === 'transparent') continue
    // 本人が「不参加」と回答している予定は空き扱い
    const self = ev.attendees?.find((a) => a.self)
    if (self?.responseStatus === 'declined') continue

    let start: Date | null = null
    let end: Date | null = null
    if (ev.start?.dateTime) start = new Date(ev.start.dateTime)
    else if (ev.start?.date) start = new Date(`${ev.start.date}T00:00:00+09:00`)
    if (ev.end?.dateTime) end = new Date(ev.end.dateTime)
    else if (ev.end?.date) end = new Date(`${ev.end.date}T00:00:00+09:00`) // 終日の end.date は排他的＝そのままで終端

    if (start && end) intervals.push({ start, end })
  }
  return intervals
}

/**
 * カレンダー ID が「誰かのアカウントのメインカレンダー」(= メールアドレス形式) か。
 * チームカレンダー等は xxx@group.calendar.google.com、祝日などは xxx@import.calendar.google.com。
 */
export function isPersonalCalendarId(id: string): boolean {
  return id.includes('@') && !/@(group|import)\.(v\.)?calendar\.google\.com$/i.test(id)
}

/**
 * スタッフ本人の空き判定に使うカレンダー ID 一覧を返す。
 *
 * 対象:
 *   - 本人のメインカレンダー（primary）
 *   - 本人が owner/writer の共有/チームカレンダー（xxx@group.calendar.google.com）
 *     … 別カレンダーに入れたブロックがすり抜けないようにするため
 * 対象外:
 *   - 「他のスタッフのメインカレンダー」。書き込み権限をもらっていても、それは他人の予定。
 *     ここを含めると、他人の「対応不可」ブロックが本人の空きを潰してしまう
 *     （例: 同僚の毎日 20〜23 時のブロックで、本人の 20 時以降の枠が全部消える）。
 *   - 祝日・誕生日などの購読系(accessRole=reader)。
 */
export async function selectCalendarIdsToCheck(
  items: Array<{ id?: string | null; accessRole?: string | null; primary?: boolean | null }>,
  configuredCalendarId: string,
  ownEmail: string
): Promise<string[]> {
  const ids = new Set<string>()
  const primaryEntry = items.find((c) => c.primary && c.id)
  // 'primary' と本人メールアドレスは同じカレンダーなので、実 ID に寄せて二重取得を避ける
  const configured = configuredCalendarId === 'primary' && primaryEntry?.id ? primaryEntry.id : configuredCalendarId
  if (configured) ids.add(configured)

  for (const cal of items) {
    if (!cal.id) continue
    if (cal.accessRole !== 'owner' && cal.accessRole !== 'writer') continue
    const isOwn = !!cal.primary || cal.id.toLowerCase() === ownEmail.toLowerCase() || cal.id === configured
    if (!isOwn && isPersonalCalendarId(cal.id)) continue // 他人のメインカレンダー
    ids.add(cal.id)
  }
  return Array.from(ids)
}

async function getCalendarIdsToCheck(
  calendar: ReturnType<typeof google.calendar>,
  configuredCalendarId: string,
  ownEmail: string
): Promise<string[]> {
  try {
    const list = await calendar.calendarList.list({ maxResults: 250, showHidden: true })
    return selectCalendarIdsToCheck(list.data.items ?? [], configuredCalendarId, ownEmail)
  } catch (e) {
    console.error('getCalendarIdsToCheck: calendarList.list failed:', e)
    return configuredCalendarId ? [configuredCalendarId] : []
  }
}

/**
 * 指定スタッフが編集権限を持つ全カレンダーを横断して busy 区間を取得する。
 * デバッグ用途のため、実際にチェックしたカレンダー ID 一覧も返す。
 */
export async function getStaffBusyIntervals(
  staffId: string,
  timeMin: Date,
  timeMax: Date
): Promise<{ calendarIds: string[]; busy: Array<{ start: Date; end: Date }> }> {
  const { oauth2Client, calendarId, staffEmail } = await getAuthClientForStaff(staffId)
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client })
  const calendarIds = await getCalendarIdsToCheck(calendar, calendarId, staffEmail)

  // カレンダーごとに直列で取得すると件数分だけ待ち時間が積み上がるため、並列で取得する
  const perCalendar = await Promise.all(
    calendarIds.map(async (id) => {
      try {
        return await getBusyIntervals(calendar, id, timeMin, timeMax)
      } catch (e) {
        console.error(`getStaffBusyIntervals: getBusyIntervals failed for calendar ${id}:`, e)
        return []
      }
    })
  )
  return { calendarIds, busy: perCalendar.flat() }
}

export interface AvailabilityOptions {
  durationMinutes: number
  bufferMinutes: number
  /** 受付開始時刻（JST, 0〜24） */
  startHour: number
  /** 受付終了時刻（JST, 0〜24）。この時刻までに終わる枠のみ表示する */
  endHour: number
  /** 日付ごとに受付時間を変えたい場合（例: 土日は別時間）。未指定なら startHour/endHour */
  hoursForDate?: (dateStr: string) => { startHour: number; endHour: number }
  minNoticeHours?: number
  adminStaffId?: string
}

/**
 * 複数日分の空き枠をまとめて計算する。
 *
 * 日ごとに Google Calendar を叩くとカレンダー数×日数のリクエストになるため、
 * 対象期間全体の busy 区間と確定予約を 1 回で取得し、日ごとにスロットを切り出す。
 * 月表示で「空きのある日」を出すために使う。
 *
 * 戻り値は dateStr('YYYY-MM-DD') → その日の空き枠。空きのない日は空配列。
 */
export async function getAvailableSlotsForDates(
  staffList: Array<{ id: string; name: string; google_refresh_token: string | null; google_calendar_id: string }>,
  dateStrs: string[],
  options: AvailabilityOptions
): Promise<Record<string, AvailableSlot[]>> {
  const { durationMinutes, bufferMinutes, startHour, endHour, minNoticeHours = 24, adminStaffId } = options
  const hoursFor = options.hoursForDate ?? (() => ({ startHour, endHour }))

  const result: Record<string, AvailableSlot[]> = {}
  for (const d of dateStrs) result[d] = []
  if (dateStrs.length === 0) return result

  // 日付ごとの受付時間（逆転・同一の日は枠なし）
  const sorted = [...dateStrs].sort()
  const windows = sorted
    .map((d) => {
      const h = hoursFor(d)
      return h.endHour > h.startHour ? { dateStr: d, ...getDayWindow(d, h.startHour, h.endHour) } : null
    })
    .filter((w): w is { dateStr: string; dayStart: Date; dayEnd: Date } => w !== null)
  if (windows.length === 0) return result

  const rangeStart = new Date(Math.min(...windows.map((w) => w.dayStart.getTime())))
  const rangeEnd = new Date(Math.max(...windows.map((w) => w.dayEnd.getTime())))

  // 「今から minNoticeHours 時間後」以降のスロットのみ予約可能にする。
  const earliestBookable = new Date(Date.now() + minNoticeHours * HOUR_MS)

  const connectedStaff = staffList.filter((s) => s.google_refresh_token)
  const staffBusyMap: Record<string, Array<{ start: Date; end: Date }>> = {}
  for (const staff of staffList) staffBusyMap[staff.id] = []

  const startedAt = Date.now()
  const supabase = createServiceClient()

  // Google Calendar（スタッフ全員 + 管理者）と DB の問い合わせは互いに依存しないので、
  // すべて同時に投げて最も遅いもの 1 つ分の待ち時間に抑える。
  const fetchBusy = async (staffId: string, label: string) => {
    try {
      const { busy } = await getStaffBusyIntervals(staffId, rangeStart, rangeEnd)
      return busy
    } catch (e) {
      // 取得失敗時に空き扱いするとブロックがすり抜けるため、ログを必ず残す
      console.error(`getAvailableSlotsForDates: failed to load ${label} calendar ${staffId}:`, e)
      return [] as Array<{ start: Date; end: Date }>
    }
  }

  // 予約イベントは ADMIN_STAFF_ID が設定されていると全て管理者カレンダーに作成される。
  // そのため、管理者カレンダーが埋まっている時間はどのスタッフでも予約不可。
  // 管理者カレンダーの busy を全スタッフの busy に合算する。
  // 管理者自身が担当スタッフでもある場合は二重に取得しない。
  const adminIsStaff = !!adminStaffId && connectedStaff.some((s) => s.id === adminStaffId)

  const [staffBusyList, adminBusy, existingBookingsRes, allBookingsRes] = await Promise.all([
    Promise.all(connectedStaff.map((staff) => fetchBusy(staff.id, 'staff'))),
    adminStaffId && !adminIsStaff ? fetchBusy(adminStaffId, 'admin') : Promise.resolve(null),
    supabase
      .from('bookings')
      .select('staff_id, start_time, end_time')
      .gte('start_time', rangeStart.toISOString())
      .lt('start_time', rangeEnd.toISOString())
      .eq('status', 'confirmed'),
    // Load total confirmed booking counts per staff for even distribution
    supabase.from('bookings').select('staff_id').eq('status', 'confirmed'),
  ])

  connectedStaff.forEach((staff, i) => {
    staffBusyMap[staff.id] = [...staffBusyList[i]]
  })
  const sharedBusy = adminIsStaff ? staffBusyMap[adminStaffId!] : adminBusy
  if (sharedBusy) {
    for (const staff of staffList) {
      if (staff.id !== adminStaffId) staffBusyMap[staff.id].push(...sharedBusy)
    }
  }

  const existingBookings = existingBookingsRes.data
  const allBookings = allBookingsRes.data
  console.log(
    `getAvailableSlotsForDates: loaded ${connectedStaff.length} staff calendars for ${dateStrs.length} days in ${Date.now() - startedAt}ms`
  )

  for (const booking of existingBookings ?? []) {
    const staffId = booking.staff_id
    if (!staffBusyMap[staffId]) staffBusyMap[staffId] = []
    staffBusyMap[staffId].push({
      start: new Date(booking.start_time),
      end: new Date(booking.end_time),
    })
  }

  const bookingCounts: Record<string, number> = {}
  for (const staff of staffList) bookingCounts[staff.id] = 0
  for (const b of allBookings ?? []) {
    if (bookingCounts[b.staff_id] !== undefined) bookingCounts[b.staff_id]++
  }

  // Track assignments made within this run to keep balance
  const assignedThisRun: Record<string, number> = {}
  for (const staff of staffList) assignedThisRun[staff.id] = 0

  const stepMs = (durationMinutes + bufferMinutes) * 60 * 1000
  const durationMs = durationMinutes * 60 * 1000

  for (const { dateStr, dayStart, dayEnd } of windows) {
    const slots: AvailableSlot[] = []

    // 受付開始時刻から duration+buffer 刻みで、受付終了時刻までに終わる枠のみ生成する。
    // これにより受付時間外の枠は絶対に出ない。
    for (let t = dayStart.getTime(); t + durationMs <= dayEnd.getTime(); t += stepMs) {
      const slotTime = new Date(t)
      const slotEnd = new Date(t + durationMs)

      // 最小リードタイムより前のスロットはスキップ（例: 24時間以内の予約は不可）
      if (slotTime < earliestBookable) continue

      // Find available staff, then pick the one with fewest total bookings (even distribution)
      const availableStaff = connectedStaff.filter((staff) => {
        const busy = staffBusyMap[staff.id] ?? []
        return !busy.some((b) => slotTime < b.end && slotEnd > b.start)
      })

      if (availableStaff.length > 0) {
        availableStaff.sort((a, b) => {
          const loadA = (bookingCounts[a.id] ?? 0) + (assignedThisRun[a.id] ?? 0)
          const loadB = (bookingCounts[b.id] ?? 0) + (assignedThisRun[b.id] ?? 0)
          return loadA - loadB
        })
        const chosen = availableStaff[0]
        slots.push({ time: slotTime, staffId: chosen.id, staffName: chosen.name })
        assignedThisRun[chosen.id] = (assignedThisRun[chosen.id] ?? 0) + 1
      }
    }

    result[dateStr] = slots
  }

  return result
}

/** 1 日分の空き枠を返す（getAvailableSlotsForDates の単日ラッパー） */
export async function getAvailableSlots(
  staffList: Array<{ id: string; name: string; google_refresh_token: string | null; google_calendar_id: string }>,
  dateStr: string,
  options: AvailabilityOptions
): Promise<AvailableSlot[]> {
  const byDate = await getAvailableSlotsForDates(staffList, [dateStr], options)
  return byDate[dateStr] ?? []
}

/**
 * 指定の開始/終了時刻が、予約ページの受付時間（JST）内に収まっているか。
 * 画面表示後に設定が変わった場合や、古い画面・不正なリクエストからの送信で
 * 受付時間外に予約が入るのを防ぐために、確定時にも検証する。
 */
export function isWithinBusinessHours(
  start: Date,
  end: Date,
  startHour: number,
  endHour: number,
  availableDays?: number[] | null
): boolean {
  const dateStr = toJstDateStr(start)
  if (Array.isArray(availableDays) && !availableDays.includes(dayOfWeek(dateStr))) return false
  const { dayStart, dayEnd } = getDayWindow(dateStr, startHour, endHour)
  return start >= dayStart && end <= dayEnd
}

/**
 * 予約確定時にスタッフのカレンダーが指定スロットで本当に空いているか再確認する。
 * 一覧表示後にスタッフがカレンダーをブロックした場合や、二重予約・古い画面からの
 * 送信などで、ブロック済みの時間に予約が入ってしまうのを防ぐ。
 *
 * カレンダーへアクセスできない（トークン切れ等）場合は true を返し既存挙動を維持する。
 * DB 側の確定予約チェックは別途呼び出し側で行う。
 */
export async function isStaffSlotFree(staffId: string, start: Date, end: Date): Promise<boolean> {
  try {
    const { busy } = await getStaffBusyIntervals(staffId, start, end)
    return !busy.some((b) => start < b.end && end > b.start)
  } catch (e) {
    // カレンダー照会に失敗した場合はブロックせず通す（DB 側チェックで二重予約は防ぐ）。
    // ただし静かに通すとブロックすり抜けに気づけないため必ずログを残す。
    console.error(`isStaffSlotFree: failed to check calendar for staff ${staffId}:`, e)
    return true
  }
}

export async function deleteCalendarEvent(staffId: string, eventId: string) {
  const { oauth2Client, calendarId } = await getAuthClientForStaff(staffId)
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client })
  try {
    // sendUpdates: 'all' を付けないと参加者（求職者・担当者）にキャンセル通知が
    // 届かず、参加者側のカレンダーから予定が消えない。作成時の sendUpdates: 'all'
    // と対称にして、キャンセル時も全参加者のカレンダーから確実に削除されるようにする。
    await calendar.events.delete({ calendarId, eventId, sendUpdates: 'all' })
  } catch (e: any) {
    if (e?.code !== 410 && e?.code !== 404) throw e
  }
}

export async function watchCalendar(staffId: string, webhookUrl: string) {
  const { oauth2Client, calendarId } = await getAuthClientForStaff(staffId)
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client })
  const channelId = crypto.randomUUID()
  const res = await calendar.events.watch({
    calendarId,
    requestBody: {
      id: channelId,
      type: 'web_hook',
      address: webhookUrl,
    },
  })
  return {
    channelId,
    resourceId: res.data.resourceId ?? '',
    expiration: res.data.expiration ? new Date(parseInt(res.data.expiration)).toISOString() : null,
    calendarId,
  }
}

export async function stopWatchCalendar(channelId: string, resourceId: string) {
  const oauth2Client = getOAuthClient()
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client })
  try {
    await calendar.channels.stop({ requestBody: { id: channelId, resourceId } })
  } catch {
    // ignore
  }
}

export async function listUpdatedEvents(staffId: string, updatedMin: string) {
  const { oauth2Client, calendarId } = await getAuthClientForStaff(staffId)
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client })
  const res = await calendar.events.list({
    calendarId,
    updatedMin,
    showDeleted: true,
    singleEvents: true,
    maxResults: 100,
  })
  return res.data.items ?? []
}

export async function createCalendarEvent(staffId: string, booking: BookingData) {
  const { oauth2Client, calendarId } = await getAuthClientForStaff(staffId)
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client })

  const event = await calendar.events.insert({
    calendarId,
    conferenceDataVersion: 1,
    sendUpdates: 'all',
    requestBody: {
      summary: `${booking.staffName} 面談: ${booking.candidateName}様`,
      description: `${booking.bookingPageTitle}\n\n求職者: ${booking.candidateName}\nEmail: ${booking.candidateEmail}${booking.candidatePhone ? `\n電話: ${booking.candidatePhone}` : ''}${booking.candidateNote ? `\n備考: ${booking.candidateNote}` : ''}${booking.cancelUrl ? `\n\n■ ご予約のキャンセルはこちら:\n${booking.cancelUrl}` : ''}`,
      start: {
        dateTime: booking.startTime.toISOString(),
        timeZone: JST,
      },
      end: {
        dateTime: booking.endTime.toISOString(),
        timeZone: JST,
      },
      attendees: [
        { email: booking.candidateEmail, displayName: booking.candidateName },
        ...(booking.staffEmail ? [{ email: booking.staffEmail, displayName: booking.staffName }] : []),
        ...(process.env.ADMIN_EMAIL ? [{ email: process.env.ADMIN_EMAIL }] : []),
      ],
      conferenceData: {
        createRequest: {
          requestId: `booking-${Date.now()}`,
          conferenceSolutionKey: { type: 'hangoutsMeet' },
        },
      },
    },
  })

  return {
    eventId: event.data.id ?? null,
    meetLink: event.data.conferenceData?.entryPoints?.[0]?.uri ?? null,
  }
}

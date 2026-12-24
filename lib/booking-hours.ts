import { dayOfWeek } from './jst'

/** 受付時間の設定を持つ予約ページの最小限の形 */
export interface PageHours {
  available_start_hour?: number | null
  available_end_hour?: number | null
  /** 土日用。NULL/未設定なら平日と同じ */
  weekend_start_hour?: number | null
  weekend_end_hour?: number | null
}

export interface HourRange {
  startHour: number
  endHour: number
}

/** 土曜(6)・日曜(0) か */
export function isWeekend(dateStr: string): boolean {
  const dow = dayOfWeek(dateStr)
  return dow === 0 || dow === 6
}

/** 平日の受付時間 */
export function getWeekdayHours(page: PageHours): HourRange {
  return { startHour: page.available_start_hour ?? 9, endHour: page.available_end_hour ?? 18 }
}

/** 土日の受付時間（未設定なら平日と同じ） */
export function getWeekendHours(page: PageHours): HourRange {
  if (page.weekend_start_hour == null || page.weekend_end_hour == null) return getWeekdayHours(page)
  return { startHour: page.weekend_start_hour, endHour: page.weekend_end_hour }
}

/** 土日が平日と別の受付時間になっているか */
export function hasWeekendHours(page: PageHours): boolean {
  return page.weekend_start_hour != null && page.weekend_end_hour != null
}

/** 'YYYY-MM-DD'（JST）の受付時間 */
export function getHoursForDate(page: PageHours, dateStr: string): HourRange {
  return isWeekend(dateStr) ? getWeekendHours(page) : getWeekdayHours(page)
}

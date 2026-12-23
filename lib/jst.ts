/**
 * 日本時間(JST, UTC+9, 夏時間なし)の日付計算ユーティリティ。
 *
 * サーバー(Vercel)は UTC で動くため、「今日」「曜日」「何時」を Date の
 * ローカルゲッターで求めると 1 日ずれる。日付は常に 'YYYY-MM-DD' 文字列で
 * 受け渡し、計算はここに集約する。
 */

export const HOUR_MS = 60 * 60 * 1000
export const DAY_MS = 24 * HOUR_MS
const JST_OFFSET_MS = 9 * HOUR_MS

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function isDateStr(s: unknown): s is string {
  return typeof s === 'string' && DATE_RE.test(s)
}

/** 'YYYY-MM-DD' の JST 0:00 を表す Date */
export function jstMidnight(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00+09:00`)
}

/** Date を JST の 'YYYY-MM-DD' に変換 */
export function toJstDateStr(date: Date): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10)
}

/** 今日(JST)の 'YYYY-MM-DD' */
export function todayJst(): string {
  return toJstDateStr(new Date())
}

/** 'YYYY-MM-DD' に日数を加算 */
export function addDaysStr(dateStr: string, days: number): string {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** 'YYYY-MM-DD' の曜日 (0=日 … 6=土) */
export function dayOfWeek(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay()
}

/** 'YYYY-MM-DD' の受付開始/終了時刻 (JST, 0〜24 時) を Date で返す */
export function getDayWindow(dateStr: string, startHour: number, endHour: number) {
  const midnight = jstMidnight(dateStr).getTime()
  return {
    dayStart: new Date(midnight + startHour * HOUR_MS),
    dayEnd: new Date(midnight + endHour * HOUR_MS),
  }
}

/** 0〜24 の整数時刻を '9:00' のような表示に */
export function formatHour(hour: number): string {
  return `${hour}:00`
}

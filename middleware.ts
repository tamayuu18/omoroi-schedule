import { NextRequest, NextResponse } from 'next/server'

/**
 * 管理者ログインが必要なパスかどうか。
 *
 * /admin 配下の画面に加え、管理用 API も保護する（スタッフ一覧・予約ページ設定・
 * 予約一覧・診断用エンドポイントなど）。予約ページ本体が使う API は公開のまま。
 */
function isAdminOnly(req: NextRequest): boolean {
  const { pathname, searchParams } = req.nextUrl
  const method = req.method.toUpperCase()

  if (pathname.startsWith('/admin')) return pathname !== '/admin/login'
  if (!pathname.startsWith('/api')) return false

  // --- 公開 API（予約ページ・外部連携が使う） ---
  if (pathname === '/api/admin/login') return false
  if (pathname === '/api/availability') return false
  if (pathname.startsWith('/api/bookings/cancel')) return false // 予約者本人のキャンセル
  if (pathname === '/api/bookings' && method === 'POST') return false // 予約作成
  if (pathname === '/api/booking-pages' && method === 'GET' && searchParams.get('slug')) return false // 予約ページ表示
  if (pathname === '/api/google/callback' || pathname === '/api/google/calendar-webhook') return false // Google からの呼び出し
  if (pathname === '/api/google/auth') return false // スタッフ本人がカレンダー連携を始めるリンク

  // --- それ以外の API は管理者専用 ---
  // /api/staff, /api/staff/[id], /api/booking-pages (一覧/作成), /api/booking-pages/[id],
  // /api/bookings (一覧), /api/bookings/[id], /api/debug/*, /api/google/watch
  return true
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl

  if (!isAdminOnly(req)) return NextResponse.next()

  const adminPassword = process.env.ADMIN_PASSWORD
  if (!adminPassword) return NextResponse.next()

  const session = req.cookies.get('admin_session')?.value
  if (session === adminPassword) return NextResponse.next()

  if (pathname.startsWith('/api')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const loginUrl = new URL('/admin/login', req.url)
  loginUrl.searchParams.set('redirect', pathname)
  return NextResponse.redirect(loginUrl)
}

export const config = {
  matcher: ['/admin/:path*', '/api/:path*'],
}

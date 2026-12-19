import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell, CheckCircle2, CircleDot, Gift, HelpCircle, Loader2, MessageSquare, PlayCircle, Trash2, X } from 'lucide-react'
import { useAuth } from '../../context/useAuth'
import useVisiblePolling from '../../hooks/useVisiblePolling'
import { formatDateShort } from '../../utils/time'
import { resolveCompletionFlow } from '../shared/taskCompletion'
import { getTaskById } from '../../services/taskService'
import { getTeacherStudentTask } from '../../services/teacherService'
import {
  getParentNotifications,
  getStudentNotifications,
  getTeacherNotifications,
  markAllParentNotificationsRead,
  markAllStudentNotificationsRead,
  markAllTeacherNotificationsRead,
  markParentNotificationRead,
  markStudentNotificationRead,
  markTeacherNotificationRead,
} from '../../services/notificationService'
import RequestDetailModal from '../shared/requests/RequestDetailModal'

const TaskAnswerSheetModal = lazy(() => import('../student/components/TaskAnswerSheetModal'))
const TaskOpticalResultModal = lazy(() => import('../teacher/components/TaskOpticalResultModal'))
const TaskDetailModal = lazy(() => import('../teacher/components/TaskDetailModal'))
const GiftManagerModal = lazy(() => import('../parent/components/GiftManagerModal'))

const POLL_MS = 30000
// Zil "yeni olanlar" için — uzun bir duvar yerine son birkaç bildirim yeter.
// "Temizle" sunucu tarafında bu sınırdan bağımsız hepsini okundu işaretler.
const LIST_LIMIT = 15

const SERVICES = {
  parent: {
    list: getParentNotifications,
    markRead: markParentNotificationRead,
    markAll: markAllParentNotificationsRead,
  },
  teacher: {
    list: getTeacherNotifications,
    markRead: markTeacherNotificationRead,
    markAll: markAllTeacherNotificationsRead,
  },
  student: {
    list: getStudentNotifications,
    markRead: markStudentNotificationRead,
    markAll: markAllStudentNotificationsRead,
  },
}

const ACTION_LABEL = {
  task_completed: 'görevi tamamladı',
  task_partially_completed: 'görevi kısmen tamamladı',
  task_started: 'göreve başladı',
  help_requested: 'yardım istedi',
}

const REQUEST_STATUS_LABEL = {
  tamamlandi: 'Tamamlandı',
  iptal: 'İptal edildi',
  beklemede: 'yeniden beklemeye alındı',
}

function ActionIcon({ action }) {
  if (action === 'task_completed') return <CheckCircle2 size={14} className="text-emerald-600" aria-hidden="true" />
  if (action === 'task_partially_completed') return <CircleDot size={14} className="text-amber-500" aria-hidden="true" />
  if (action === 'help_requested') return <HelpCircle size={14} className="text-panel-red" aria-hidden="true" />
  if (action === 'gift_opened') return <Gift size={14} className="text-fuchsia-600" aria-hidden="true" />
  if (action === 'request_new_message' || action === 'request_status_changed') {
    return <MessageSquare size={14} className="text-panel-blue" aria-hidden="true" />
  }
  return <PlayCircle size={14} className="text-panel-blue" aria-hidden="true" />
}

function formatRelativeTime(iso) {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return ''
  const diffSec = Math.round((Date.now() - then) / 1000)
  if (diffSec < 60) return 'az önce'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} dk önce`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} sa önce`
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)} gün önce`
  return new Date(iso).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })
}

// İşlem tarihinin yanında birebir saat de görünsün: bugünse "14:32",
// daha eskiyse "7 Eyl · 14:32".
function formatExactTimestamp(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const time = date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return time
  return `${date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })} · ${time}`
}

const ACTION_ACCENT = {
  task_completed: 'border-l-emerald-400',
  task_partially_completed: 'border-l-amber-400',
  help_requested: 'border-l-panel-red',
  task_started: 'border-l-panel-blue',
  request_new_message: 'border-l-panel-blue',
  request_status_changed: 'border-l-panel-blue',
  gift_opened: 'border-l-fuchsia-400',
}

// Hediye bildirimi (kind: 'gift'): öğrenci Günlük Hediye Kutusu'nu açtı (bkz. api/src/dailyGifts.js).
function giftNotificationDetail(notif) {
  const parts = [`${notif.giftEmoji || '🎁'} ${notif.giftTitle}`]
  if (notif.giftDate) parts.push(formatDateShort(notif.giftDate))
  parts.push(notif.deliveredAt ? 'verildi' : 'vermeyi unutmayın')
  return parts.join(' · ')
}

function resourceLabel(notif) {
  if (notif.resourceBookName) {
    return notif.publisherName ? `${notif.publisherName} — ${notif.resourceBookName}` : notif.resourceBookName
  }
  return notif.taskTitle || 'Görev'
}

function buildDetailLine(notif) {
  const parts = []
  if (notif.taskDate) parts.push(formatDateShort(notif.taskDate))
  if (notif.subject) parts.push(notif.subject)
  parts.push(resourceLabel(notif))
  if (notif.targetQuestionCount) parts.push(`${notif.targetQuestionCount} soru`)
  if (notif.action === 'task_completed' && notif.correctCount != null) {
    parts.push(`${notif.correctCount}D · ${notif.wrongCount ?? 0}Y · ${notif.blankCount ?? 0}B`)
  }
  return parts.join(' · ')
}

// Talep bildirimleri (kind: 'request'): fromAdmin=true ise "talebiniz güncellendi"
// (yönetici sizi bilgilendirdi), false ise admin bildirim zilinde "birisi yazdı"
// yayını (bkz. api/src/notifications.js fetchUnreadRequestNotifications).
function requestNotificationTitle(notif) {
  if (notif.action === 'request_status_changed') {
    return notif.fromAdmin ? 'Talebiniz güncellendi' : 'Bir talep güncellendi'
  }
  if (notif.fromAdmin) return 'Yönetici yanıtladı'
  return `${notif.actorName || 'Biri'} yazdı`
}

function requestNotificationDetail(notif) {
  if (notif.action === 'request_status_changed') {
    const statusLabel = REQUEST_STATUS_LABEL[notif.status] || notif.status
    return notif.bodySnippet ? `${notif.requestTitle} · ${statusLabel} — ${notif.bodySnippet}` : `${notif.requestTitle} · ${statusLabel}`
  }
  return notif.bodySnippet ? `${notif.requestTitle} · "${notif.bodySnippet}"` : notif.requestTitle
}

export default function NotificationBell({ role }) {
  const { authUser } = useAuth()
  const navigate = useNavigate()
  const service = SERVICES[role]
  const [open, setOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [markingAll, setMarkingAll] = useState(false)
  const [detail, setDetail] = useState(null) // { notif, task } | { notif, error }
  const [detailLoading, setDetailLoading] = useState(false)
  const [requestDetailId, setRequestDetailId] = useState(null)
  const [giftStudent, setGiftStudent] = useState(null) // { id, name } — Hediyeler penceresi
  const menuRef = useRef(null)

  const refresh = useCallback(async () => {
    if (!service) return
    try {
      const { notifications: rows, unreadCount: count } = await service.list({ limit: LIST_LIMIT })
      setNotifications(rows)
      setUnreadCount(count)
      setError('')
    } catch (err) {
      setError(err?.message || 'Bildirimler yüklenemedi.')
    }
  }, [service])

  // Kimlik değişince (admin impersonate, öğrenci görünümünden çıkış) eski veriyi temizle.
  useEffect(() => {
    setNotifications([])
    setUnreadCount(0)
    setOpen(false)
    setDetail(null)
    setError('')
  }, [authUser?.id])

  useEffect(() => {
    setLoading(true)
    refresh().finally(() => setLoading(false))
  }, [refresh])

  useVisiblePolling(refresh, POLL_MS)

  useEffect(() => {
    if (!open) return undefined
    const handleClick = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  // Liste yalnızca okunmamışları gösterir: okunan satır listeden düşer.
  const dismissRow = (activityId) => {
    setNotifications((rows) => rows.filter((row) => row.id !== activityId))
    setUnreadCount((count) => Math.max(0, count - 1))
  }

  const handleRowClick = async (notif) => {
    dismissRow(notif.id)
    service.markRead(notif.id).catch(() => refresh())

    if (notif.kind === 'gift') {
      setOpen(false)
      setGiftStudent({ id: notif.studentId, name: notif.studentName || '' })
      return
    }

    if (notif.kind === 'request') {
      setOpen(false)
      // fromAdmin: yönetici size yazdı/durum değiştirdi → kendi talep detayınızı açın.
      // değilse: bu bir admin yayını (birisi yeni mesaj yazdı) → Talepler ekranına git.
      if (notif.fromAdmin) {
        setRequestDetailId(notif.requestId)
      } else {
        navigate('/parent/admin/book-requests')
      }
      return
    }

    if (!notif.taskId) return

    setOpen(false)
    setDetail({ notif })
    setDetailLoading(true)
    try {
      const task =
        role === 'teacher'
          ? await getTeacherStudentTask(notif.studentTeacherId, notif.taskId)
          : await getTaskById(notif.taskId, { studentId: notif.studentId })
      setDetail({ notif, task })
    } catch (err) {
      setDetail({ notif, error: err?.message || 'Görev detayı yüklenemedi.' })
    } finally {
      setDetailLoading(false)
    }
  }

  // "Temizle": görünen tüm bildirimleri okundu işaretler → liste (yalnızca okunmamış)
  // boşalır. İşlem kayıtları silinmez, sadece zilden düşer.
  const handleClearAll = async () => {
    setMarkingAll(true)
    setNotifications([])
    setUnreadCount(0)
    try {
      await service.markAll()
    } catch {
      // hata olursa bir sonraki yoklama gerçek durumu geri getirir
    } finally {
      setMarkingAll(false)
      refresh()
    }
  }

  if (!service) return null

  const badge = unreadCount > 9 ? '9+' : String(unreadCount)

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={unreadCount > 0 ? `Bildirimler (${unreadCount} okunmamış)` : 'Bildirimler'}
        className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
          open
            ? 'border-panel-blue-soft bg-panel-blue-soft/50 text-panel-text'
            : 'border-transparent text-panel-text-muted hover:border-panel-border hover:bg-panel-surface-soft hover:text-panel-text'
        }`}
      >
        <Bell size={17} aria-hidden="true" />
        {unreadCount > 0 ? (
          <span className="absolute -right-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-panel-red px-1 text-[10px] font-bold leading-4 text-white">
            {badge}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="fixed inset-x-3 top-16 z-50 max-h-[calc(100dvh-5rem)] min-w-0 overflow-y-auto rounded-2xl border border-panel-border bg-panel-surface shadow-[0_18px_48px_rgba(31,36,77,0.16)] sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:max-h-[30rem] sm:w-[26rem]">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-panel-border bg-panel-surface-soft/95 px-3 py-2 backdrop-blur">
            <span className="text-[13px] font-extrabold text-panel-text">Bildirimler</span>
            {notifications.length > 0 ? (
              <button
                type="button"
                onClick={handleClearAll}
                disabled={markingAll}
                className="flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold text-panel-text-muted hover:bg-panel-surface hover:text-panel-text disabled:opacity-60"
              >
                <Trash2 size={12} aria-hidden="true" />
                Temizle
              </button>
            ) : null}
          </div>

          {loading && notifications.length === 0 ? (
            <div className="flex items-center justify-center gap-2 px-4 py-6 text-[13px] text-panel-text-muted">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Yükleniyor...
            </div>
          ) : error && notifications.length === 0 ? (
            <div className="px-4 py-6 text-center text-[13px] text-panel-text-muted">{error}</div>
          ) : notifications.length === 0 ? (
            <div className="px-4 py-6 text-center text-[13px] text-panel-text-muted">
              Yeni bildirim yok.
            </div>
          ) : (
            <ul className="divide-y divide-panel-border/60">
              {notifications.map((notif) => (
                <li key={notif.id}>
                  <button
                    type="button"
                    onClick={() => handleRowClick(notif)}
                    className={`flex w-full items-start gap-2.5 border-l-2 px-3 py-3 text-left transition-colors hover:bg-panel-surface-soft ${
                      ACTION_ACCENT[notif.action] || 'border-l-panel-border'
                    }`}
                  >
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-panel-surface-soft">
                      <ActionIcon action={notif.action} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold leading-snug text-panel-text">
                          {notif.kind === 'request' ? (
                            requestNotificationTitle(notif)
                          ) : notif.kind === 'gift' ? (
                            <>
                              {notif.studentName || 'Öğrenci'}{' '}
                              <span className="font-normal text-panel-text-muted">hediye kutusunu açtı 🎁</span>
                            </>
                          ) : (
                            <>
                              {notif.studentName || 'Öğrenci'}{' '}
                              <span className="font-normal text-panel-text-muted">
                                {ACTION_LABEL[notif.action] || 'işlem yaptı'}
                              </span>
                            </>
                          )}
                        </span>
                        <span className="flex shrink-0 flex-col items-end leading-tight">
                          <span className="text-[10px] font-medium text-panel-text-muted/80">
                            {formatRelativeTime(notif.createdAt)}
                          </span>
                          <span className="text-[10px] tabular-nums text-panel-text-muted/60">
                            {formatExactTimestamp(notif.createdAt)}
                          </span>
                        </span>
                      </span>
                      <span className="mt-1 block truncate text-[12px] leading-snug text-panel-text-muted">
                        {notif.kind === 'request'
                          ? requestNotificationDetail(notif)
                          : notif.kind === 'gift'
                            ? giftNotificationDetail(notif)
                            : buildDetailLine(notif)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {detail ? (
        <NotificationDetail
          role={role}
          detail={detail}
          loading={detailLoading}
          onClose={() => setDetail(null)}
        />
      ) : null}

      {requestDetailId ? (
        <RequestDetailModal requestId={requestDetailId} onClose={() => setRequestDetailId(null)} />
      ) : null}

      {giftStudent ? (
        <Suspense fallback={null}>
          <GiftManagerModal
            studentId={giftStudent.id}
            studentName={giftStudent.name}
            onClose={() => setGiftStudent(null)}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

function NotificationDetail({ role, detail, loading, onClose }) {
  const { notif, task, error } = detail

  if (loading || (!task && !error)) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
        <div className="flex items-center gap-2 rounded-2xl bg-panel-surface px-5 py-4 text-sm text-panel-text-muted shadow-panel-1">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Görev detayı yükleniyor...
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
        <div
          className="w-full max-w-sm rounded-2xl bg-panel-surface p-5 shadow-panel-1"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-bold text-panel-text">Görev detayı</h2>
            <button type="button" aria-label="Kapat" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
          <p className="text-sm text-panel-text-muted">{error}</p>
        </div>
      </div>
    )
  }

  const flow = resolveCompletionFlow(task)

  if (flow === 'answer_sheet') {
    return (
      <Suspense fallback={null}>
        {role === 'teacher' ? (
          <TaskOpticalResultModal task={task} studentTeacherId={notif.studentTeacherId} onClose={onClose} />
        ) : (
          <TaskAnswerSheetModal
            task={task}
            lessonLabel={task.subject || 'Görev'}
            photoMode="view"
            studentId={notif.studentId}
            onClose={onClose}
          />
        )}
      </Suspense>
    )
  }

  return (
    <Suspense fallback={null}>
      <TaskDetailModal task={task} onClose={onClose} />
    </Suspense>
  )
}

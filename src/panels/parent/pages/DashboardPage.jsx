import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../../context/useAuth'
import { AlertTriangle, CalendarDays, Gift, Plus, Sparkles, Users } from 'lucide-react'
import { cachedGet } from '../../../services/authClient'
import { getTasksForDate, patchTask, createTask, removeTask } from '../../../services/taskService'
import { getSchoolSchedule, getBacklogAndCompletedTasks, getTeacherLessonSchedule, buildTeacherLessonTasksForDate } from '../../../services/weeklyPlanService'
import { getRequests, updateRequestStatus } from '../../../services/studentRequestService'
import { evaluateDayBalance } from '../../../utils/planInsights'
import { getSortedTasks } from '../../../utils/taskSelectors'
import { isEndedPrivateLessonForToday } from '../../../utils/lessonTasks'
import { formatDateLong, todayISODate } from '../../../utils/time'
import useVisiblePolling from '../../../hooks/useVisiblePolling'
import LoadingState from '../../shared/LoadingState'
import EmptyState from '../../shared/EmptyState'
import ConfirmationDialog from '../../shared/ConfirmationDialog'
import DailyPlanTable from '../components/DailyPlanTable'
import OnboardingChecklist from '../components/OnboardingChecklist'
import { completeTaskDirect, resolveCompletionFlow } from '../../shared/taskCompletion'
import useTaskDurationPrompt from '../../student/components/useTaskDurationPrompt'
import { useBillingGate } from '../../../context/useBillingGate'
import { DAILY_GIFT_UPDATED_EVENT, claimDailyGift, getDailyGift, updateGiftClaim } from '../../../services/dailyGiftService'
import DailyGiftCard from '../../shared/DailyGiftCard'
import { areDailyTasksComplete } from '../../../utils/dailyGiftEligibility'

const AddTaskDrawer = lazy(() => import('../components/AddTaskDrawer'))
const TaskAnswerSheetModal = lazy(() => import('../../student/components/TaskAnswerSheetModal'))
const TaskCompletionFlow = lazy(() => import('../components/TaskCompletionFlow'))
const GiftManagerModal = lazy(() => import('../components/GiftManagerModal'))

const SELECTED_STUDENT_STORAGE_KEY = 'tc.parent.selectedStudentId'
const LOW_PRIORITY_BALANCE_WARNINGS = new Set(['Mola eklenmemiş', 'Serbest zaman yok'])

function getPendingRequests(requests) {
  return requests.filter((request) => request.status === 'bekliyor')
}

function getVisibleBalanceWarnings(warnings) {
  return warnings
    .filter((warning) => warning.tone !== 'ok' && !LOW_PRIORITY_BALANCE_WARNINGS.has(warning.title))
    .slice(0, 2)
}

function ParentHomeHeader({ onAddTask, onManageGifts, students, selectedStudentId, onSelectStudent }) {
  const hasMultipleStudents = (students?.length || 0) > 1
  const selectedStudent = students?.find((student) => student.id === selectedStudentId)
  const studentName = selectedStudent?.fullName?.trim().split(/\s+/)[0] || ''

  return (
    <section className="rounded-2xl border border-panel-border bg-panel-surface px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="text-2xl font-bold text-panel-text sm:text-3xl">
              {studentName ? `${studentName} için Bugün` : 'Bugün'}
            </h1>
            {hasMultipleStudents ? (
              <label className="inline-flex w-fit items-center gap-2 rounded-full border border-panel-border bg-panel-surface-soft px-3 py-1 text-sm font-semibold text-panel-text">
                <Users size={15} aria-hidden="true" />
                <select
                  value={selectedStudentId}
                  onChange={(event) => onSelectStudent(event.target.value)}
                  aria-label="Öğrenci seç"
                  className="bg-transparent text-sm font-semibold text-panel-text focus:outline-none"
                >
                  {students.map((student) => (
                    <option key={student.id} value={student.id}>
                      {student.fullName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <p className="inline-flex w-fit items-center gap-2 rounded-full border border-panel-accent/35 bg-panel-accent-soft px-3 py-1 text-sm font-semibold text-panel-blue">
              <CalendarDays size={15} aria-hidden="true" />
              {formatDateLong(new Date())}
            </p>
          </div>
          <p className="mt-1 text-sm leading-6 text-panel-text-muted">Plan akışı, sıradaki görev ve veli aksiyonları.</p>
        </div>

        <div className="flex w-full shrink-0 gap-2 sm:w-auto">
          {onManageGifts ? (
            <button
              type="button"
              onClick={onManageGifts}
              className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl border border-panel-border px-4 text-sm font-semibold text-panel-text transition-colors hover:bg-panel-surface-soft sm:flex-none"
            >
              <Gift size={17} aria-hidden="true" />
              Hediyeler
            </button>
          ) : null}
          {onAddTask ? (
            <button
              type="button"
              onClick={onAddTask}
              className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-panel-blue px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90 active:opacity-90 sm:flex-none"
            >
              <Plus size={17} aria-hidden="true" />
              Görev Ekle
            </button>
          ) : null}
        </div>
      </div>
    </section>
  )
}

function RequestActions({ request, onApprove, onSuggestOther, onPostpone }) {
  return (
    <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
      <button
        type="button"
        onClick={() => onApprove(request)}
        className="inline-flex h-9 items-center justify-center rounded-xl bg-panel-blue px-3 text-sm font-semibold text-white hover:opacity-90"
      >
        Onayla
      </button>
      <button
        type="button"
        onClick={() => onSuggestOther(request)}
        className="inline-flex h-9 items-center justify-center rounded-xl border border-panel-border px-3 text-sm font-semibold text-panel-text hover:bg-panel-surface-soft"
      >
        Başka Saat
      </button>
      <button
        type="button"
        onClick={() => onPostpone(request)}
        className="inline-flex h-9 items-center justify-center rounded-xl border border-panel-border px-3 text-sm font-semibold text-panel-text-muted hover:bg-panel-surface-soft"
      >
        Ertele
      </button>
    </div>
  )
}

function TodaySidePanel({ requests, warnings, onApprove, onSuggestOther, onPostpone }) {
  const pendingRequests = getPendingRequests(requests)
  const visibleWarnings = getVisibleBalanceWarnings(warnings)

  if (pendingRequests.length === 0 && visibleWarnings.length === 0) {
    return null
  }

  return (
    <aside className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-5 xl:self-start">
      {pendingRequests.length > 0 ? (
        <section className="panel-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase text-panel-text-muted">Öğrenci Talebi</p>
              <h2 className="mt-2 text-lg font-bold text-panel-text">{pendingRequests.length} bekleyen talep</h2>
            </div>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-panel-sage-soft text-panel-sage">
              <Sparkles size={18} aria-hidden="true" />
            </span>
          </div>

          <div className="mt-4 flex flex-col gap-4">
            {pendingRequests.slice(0, 2).map((request) => (
              <div key={request.id} className="border-t border-panel-border pt-4 first:border-t-0 first:pt-0">
                <p className="text-sm font-medium leading-6 text-panel-text">{request.message}</p>
                <RequestActions
                  request={request}
                  onApprove={onApprove}
                  onSuggestOther={onSuggestOther}
                  onPostpone={onPostpone}
                />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {visibleWarnings.length > 0 ? (
        <section className="panel-card p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-panel-accent-soft text-panel-warm">
              <AlertTriangle size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase text-panel-text-muted">Plan Notu</p>
              <h2 className="mt-1 text-base font-semibold text-panel-text">Dikkat isteyen başlıklar</h2>
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-3">
            {visibleWarnings.map((warning) => (
              <div key={warning.title} className="rounded-xl bg-panel-accent-soft px-4 py-3">
                <p className="text-sm font-bold text-panel-text">{warning.title}</p>
                <p className="mt-1 text-sm leading-6 text-panel-text-muted">{warning.message}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </aside>
  )
}

export default function DashboardPage() {
  const { authUser } = useAuth()
  const { restricted: billingRestricted, promptPayment } = useBillingGate()
  // Sekme gece yarısını geçerek açık kalabilir; bu yüzden "bugün" sabit bir modül
  // değişkeni değil, gün değiştiğinde polling/visibilitychange ile tazelenen bir
  // state (aksi halde dashboard eski güne takılı kalır, bkz. handleVisibleRefresh).
  const [date, setDate] = useState(() => todayISODate())
  const [students, setStudents] = useState(null)
  // Son seçilen çocuğu hatırla: sayfa açılır açılmaz görev sorgusu bununla başlar,
  // /api/parent/students yanıtını beklemeden (kritik yol 2 seri istekten 1'e iner).
  const [selectedStudentId, setSelectedStudentId] = useState(() => {
    try {
      return localStorage.getItem(SELECTED_STUDENT_STORAGE_KEY) || ''
    } catch {
      return ''
    }
  })
  const [tasks, setTasks] = useState([])
  const [backlogTasks, setBacklogTasks] = useState([])
  const [completedBacklogTasks, setCompletedBacklogTasks] = useState([])
  const [requests, setRequests] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [drawerState, setDrawerState] = useState(null)
  const [deletingTask, setDeletingTask] = useState(null)
  const [answerSheetTask, setAnswerSheetTask] = useState(null)
  const [completingTask, setCompletingTask] = useState(null)
  const { askDuration, durationPrompt } = useTaskDurationPrompt()
  const [schoolSchedule, setSchoolSchedule] = useState([])
  const [schoolHolidays, setSchoolHolidays] = useState([])
  const [teacherLessonSchedule, setTeacherLessonSchedule] = useState([])
  const [banner, setBanner] = useState('')
  const bannerTimeoutRef = useRef(null)
  // Günlük Hediye Kutusu: o günün kaydı (sunucudan) ve hediye yönetimi. Kutunun kendisi
  // öğrencinin panelinde açılır; veli son görevi tamamlarsa hediye burada ayrılır ve
  // öğrenci panelini açtığında kutu onu bekler.
  const [dailyGiftClaim, setDailyGiftClaim] = useState(null)
  const [giftManagerOpen, setGiftManagerOpen] = useState(false)
  const giftClaimInFlightRef = useRef(false)

  useEffect(() => {
    let ignore = false

    cachedGet('/api/parent/students')
      .then((data) => {
        if (ignore) return
        const sorted = [...data.students].sort((a, b) => a.fullName.localeCompare(b.fullName, 'tr'))
        setStudents(sorted)
        const storedIsValid = selectedStudentId && sorted.some((student) => student.id === selectedStudentId)
        if (!storedIsValid) {
          // localStorage'daki id boş/bayat: ilk (isme göre) çocuğa düş ve o id ile
          // erken başlatılmış görev sorgusundan çıkmış olabilecek hatayı temizle.
          setLoadError('')
          setSelectedStudentId(sorted[0]?.id || '')
        }
      })
      .catch((err) => {
        if (!ignore) {
          // students'ı [] yapmıyoruz: bu, "çocuk bağlı değil" boş ekranıyla karıştırılıp
          // localStorage'dan zaten yüklenmiş "Bugün" akışını (ve açık bir modalı varsa onu)
          // yanlışlıkla unmount eder. İstek başarısız oldu, liste gerçekten boş değil.
          setLoadError(err.message)
          setLoading(false)
        }
      })

    return () => {
      ignore = true
    }
    // selectedStudentId bilerek dışarıda: yalnızca mount anındaki (localStorage'dan
    // gelen) değeri doğrulamak istiyoruz, her değişimde students'ı yeniden çekmek değil.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser?.id])

  useEffect(() => {
    if (!selectedStudentId) return
    try {
      localStorage.setItem(SELECTED_STUDENT_STORAGE_KEY, selectedStudentId)
    } catch {
      // localStorage yoksa (gizli sekme vb.) sorun değil — sadece hatırlamaz.
    }
  }, [selectedStudentId])

  useEffect(() => {
    if (!selectedStudentId) return undefined
    let ignore = false

    // Bugünün planı geldiği an sayfayı aç; ağır 30 günlük "biriken" sorgusunu bekleme.
    getTasksForDate(date, { studentId: selectedStudentId })
      .then((tasksData) => {
        if (!ignore) setTasks(tasksData)
      })
      .catch((err) => {
        if (!ignore) setLoadError(err.message)
      })
      .finally(() => {
        if (!ignore) setLoading(false)
      })

    // Biriken / bugün tamamlanan görevler: ağır 30 günlük sorgu, akışa sonradan düşer.
    getBacklogAndCompletedTasks(date, 30, { studentId: selectedStudentId })
      .then((backlogAndCompleted) => {
        if (ignore) return
        setBacklogTasks(backlogAndCompleted.backlog)
        setCompletedBacklogTasks(backlogAndCompleted.completedOn)
      })
      .catch((err) => {
        if (!ignore) setLoadError(err.message)
      })

    // Ek bilgiler görev akışının görünmesini bekletmesin.
    getRequests({ studentId: selectedStudentId })
      .then((data) => { if (!ignore) setRequests(data) })
      .catch((err) => { if (!ignore) setLoadError(err.message) })
    getTeacherLessonSchedule({ studentId: selectedStudentId })
      .then((data) => { if (!ignore) setTeacherLessonSchedule(data) })
      .catch(() => { if (!ignore) setTeacherLessonSchedule([]) })
    setDailyGiftClaim(null)
    getDailyGift(date, selectedStudentId)
      .then((data) => { if (!ignore) setDailyGiftClaim(data.claim) })
      .catch(() => {})

    return () => {
      ignore = true
    }
  }, [selectedStudentId, date])

  // Mola süresi dolduğunda backend'i sistem olarak otomatik tamamlar (bkz. tasks.js
  // autoCompleteExpiredBreaks); burada periyodik yenileme yalnızca gün özeti ve
  // akışın taze kalmasını sağlar. Sekme gece yarısını geçerek açık kaldıysa `date`
  // state'i burada tazelenir; değiştiyse yukarıdaki fetch effect'i yeni günle yeniden
  // tetiklenir (bu tick'te eski günle tekrar sorgu atmayız).
  useVisiblePolling(() => {
    if (!selectedStudentId) return
    const freshDate = todayISODate()
    if (freshDate !== date) {
      setDate(freshDate)
      return
    }
    getTasksForDate(date, { studentId: selectedStudentId })
      .then((tasksData) => setTasks(tasksData))
      .catch(() => {})
    getBacklogAndCompletedTasks(date, 30, { studentId: selectedStudentId })
      .then((backlogAndCompleted) => {
        setBacklogTasks(backlogAndCompleted.backlog)
        setCompletedBacklogTasks(backlogAndCompleted.completedOn)
      })
      .catch(() => {})
  }, 30000)

  useEffect(() => {
    if (!selectedStudentId) return
    getSchoolSchedule({ studentId: selectedStudentId })
      .then((school) => {
        setSchoolSchedule(school.entries || [])
        setSchoolHolidays(school.holidays || [])
      })
      .catch(() => {
        setSchoolSchedule([])
        setSchoolHolidays([])
      })
  }, [selectedStudentId])

  useEffect(() => () => {
    if (bannerTimeoutRef.current) window.clearTimeout(bannerTimeoutRef.current)
  }, [])

  // Hediyeler penceresinde (veya zilden açılan pencerede) "Verildi" işaretlenince kart da güncellensin.
  useEffect(() => {
    const handleGiftUpdated = (event) => {
      const updated = event.detail?.claim
      if (!updated) return
      setDailyGiftClaim((current) => (current && current.id === updated.id ? updated : current))
    }
    window.addEventListener(DAILY_GIFT_UPDATED_EVENT, handleGiftUpdated)
    return () => window.removeEventListener(DAILY_GIFT_UPDATED_EVENT, handleGiftUpdated)
  }, [])

  const showBanner = useCallback((text) => {
    if (bannerTimeoutRef.current) window.clearTimeout(bannerTimeoutRef.current)
    setBanner(text)
    bannerTimeoutRef.current = window.setTimeout(() => {
      setBanner('')
      bannerTimeoutRef.current = null
    }, 4000)
  }, [])

  const dashboardModel = useMemo(() => {
    const sortedTasks = getSortedTasks(tasks)
    return {
      balance: evaluateDayBalance(sortedTasks, { alreadySorted: true }),
    }
  }, [tasks])

  const dailyFlowTasks = useMemo(
    () =>
      [...tasks, ...buildTeacherLessonTasksForDate(teacherLessonSchedule, date)].filter(
        (task) => !isEndedPrivateLessonForToday(task, date),
      ),
    [tasks, teacherLessonSchedule, date],
  )

  // "Biriken Görev" akışı: hâlâ bekleyen gecikmiş görevler + tarihi bugün olmasa da bugün tamamlananlar.
  const backlogFlowTasks = useMemo(
    () => [...backlogTasks, ...completedBacklogTasks],
    [backlogTasks, completedBacklogTasks],
  )

  const getExistingTasksForDrawer = useCallback(
    (targetDate) => (targetDate === date ? tasks : getTasksForDate(targetDate, { studentId: selectedStudentId })),
    [tasks, selectedStudentId, date],
  )

  const handleSaveDrawerTask = async (taskData) => {
    const initialTask = drawerState?.initialTask
    if (initialTask && taskData.date === initialTask.date) {
      const updatedTask = await patchTask(initialTask.id, taskData, selectedStudentId)
      setTasks((current) => current.map((task) => (task.id === updatedTask.id ? updatedTask : task)))
    } else if (initialTask) {
      // Gün değişince görev yeniden oluşturulur — orijinal ekleyen (ör. öğretmen) korunmalı.
      await removeTask(initialTask.id, selectedStudentId)
      const createdTask = await createTask(
        taskData.date,
        { ...taskData, createdBy: initialTask.createdBy, createdByUserId: initialTask.createdByUserId },
        { studentId: selectedStudentId },
      )
      setTasks((current) => {
        const withoutInitialTask = current.filter((task) => task.id !== initialTask.id)
        return createdTask.date === date ? getSortedTasks([...withoutInitialTask, createdTask]) : withoutInitialTask
      })
    } else {
      const createdTask = await createTask(taskData.date, taskData, { studentId: selectedStudentId })
      if (createdTask.date === date) {
        setTasks((current) => getSortedTasks([...current, createdTask]))
      }
    }
    setDrawerState(null)
    showBanner('Görev kaydedildi.')
  }

  const handleAddTask = () => {
    if (billingRestricted) {
      promptPayment()
      return
    }
    setDrawerState({ defaultDate: date })
  }

  const handleDeleteConfirmed = async () => {
    try {
      await removeTask(deletingTask.id, selectedStudentId)
      setTasks((current) => current.filter((task) => task.id !== deletingTask.id))
      setDeletingTask(null)
    } catch (err) {
      setDeletingTask(null)
      setLoadError(err.message)
    }
  }

  // Son görev tamamlandıysa günün hediyesini ayırır (kutu öğrenci panelinde açılır).
  const checkDailyGift = useCallback(
    (freshTasks) => {
      if (giftClaimInFlightRef.current || dailyGiftClaim) return
      if (!areDailyTasksComplete(freshTasks, date)) return
      giftClaimInFlightRef.current = true
      claimDailyGift(date, selectedStudentId)
        .then((claim) => {
          setDailyGiftClaim(claim)
          if (claim) showBanner('Tüm görevler tamamlandı! Hediye kutusu öğrenci panelinde açılmayı bekliyor. 🎁')
        })
        .catch(() => {})
        .finally(() => {
          giftClaimInFlightRef.current = false
        })
    },
    [dailyGiftClaim, date, selectedStudentId, showBanner],
  )

  const refreshTasks = useCallback(({ checkGift = false } = {}) => {
    if (!selectedStudentId) return
    getTasksForDate(date, { studentId: selectedStudentId })
      .then((tasksData) => {
        setTasks(tasksData)
        if (checkGift) checkDailyGift(tasksData)
      })
      .catch(() => {})
    getBacklogAndCompletedTasks(date, 30, { studentId: selectedStudentId })
      .then((backlogAndCompleted) => {
        setBacklogTasks(backlogAndCompleted.backlog)
        setCompletedBacklogTasks(backlogAndCompleted.completedOn)
      })
      .catch(() => {})
  }, [selectedStudentId, date, checkDailyGift])

  const handleCompleteTask = async (task) => {
    if (resolveCompletionFlow(task) === 'direct') {
      try {
        const spentMinutes = await askDuration(task)
        await completeTaskDirect(task, selectedStudentId, spentMinutes)
        refreshTasks({ checkGift: true })
        showBanner('Görev tamamlandı.')
      } catch (err) {
        setLoadError(err.message || 'Görev tamamlanamadı.')
      }
      return
    }
    setCompletingTask(task)
  }

  const handleApproveRequest = async (request) => {
    setRequests(await updateRequestStatus(request.id, 'onaylandi', selectedStudentId))
    showBanner('Talep onaylandı.')
  }

  const handleSuggestOtherTime = async (request) => {
    setRequests(await updateRequestStatus(request.id, 'reddedildi', selectedStudentId))
    showBanner('Alternatif saat önerildi.')
  }

  const handlePostponeRequest = async (request) => {
    setRequests(await updateRequestStatus(request.id, 'ertelendi', selectedStudentId))
  }

  if (students && students.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="Bağlı öğrenci bulunamadı"
        description="Panel verilerini görebilmek için önce bir öğrenci profili eklemelisin."
      />
    )
  }

  if (loading) {
    return <LoadingState label="Bugünün planı yükleniyor..." />
  }

  const hasSidePanelContent =
    getPendingRequests(requests).length > 0 || getVisibleBalanceWarnings(dashboardModel.balance.warnings).length > 0

  return (
    <div className="mx-auto flex w-full max-w-[1480px] flex-col gap-4">
      {loadError ? (
        <div className="rounded-xl bg-panel-accent-soft px-4 py-3 text-base text-panel-warm">{loadError}</div>
      ) : null}

      {banner ? (
        <div className="rounded-xl bg-panel-sage-soft px-4 py-3 text-base text-panel-text" role="status">
          {banner}
        </div>
      ) : null}

      <ParentHomeHeader
        onAddTask={handleAddTask}
        onManageGifts={selectedStudentId ? () => setGiftManagerOpen(true) : undefined}
        students={students}
        selectedStudentId={selectedStudentId}
        onSelectStudent={(studentId) => {
          setLoading(true)
          // Biriken akış spinner beklemeden ayrı yükleniyor; önceki öğrencinin
          // biriken görevleri yeni öğrencinin akışında kısa süre görünmesin.
          setBacklogTasks([])
          setCompletedBacklogTasks([])
          setSelectedStudentId(studentId)
        }}
      />

      <OnboardingChecklist students={students} selectedStudentId={selectedStudentId} />

      {dailyGiftClaim && dailyGiftClaim.date === date ? (
        <DailyGiftCard
          claim={dailyGiftClaim}
          audience="parent"
          studentName={students?.find((student) => student.id === selectedStudentId)?.fullName || ''}
          onMarkDelivered={() =>
            updateGiftClaim(dailyGiftClaim.id, { delivered: true }, selectedStudentId)
              .then((claim) => setDailyGiftClaim(claim))
              .catch((err) => setLoadError(err.message))
          }
        />
      ) : null}

      <div
        className={`grid gap-4 xl:items-start ${
          hasSidePanelContent ? 'xl:grid-cols-[minmax(0,1fr)_320px]' : 'xl:grid-cols-1'
        }`}
      >
        <DailyPlanTable
          tasks={dailyFlowTasks}
          backlogTasks={backlogFlowTasks}
          onAddTask={handleAddTask}
          onEdit={(task) => setDrawerState({ initialTask: task })}
          onDelete={(task) => setDeletingTask(task)}
          onOpenAnswerSheet={setAnswerSheetTask}
          onCompleteTask={handleCompleteTask}
        />

        <TodaySidePanel
          requests={requests}
          warnings={dashboardModel.balance.warnings}
          onApprove={handleApproveRequest}
          onSuggestOther={handleSuggestOtherTime}
          onPostpone={handlePostponeRequest}
        />
      </div>

      {drawerState ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <AddTaskDrawer
            initialTask={drawerState.initialTask}
            initialTemplate={drawerState.initialTemplate}
            defaultDate={drawerState.defaultDate}
            getExistingTasksForDate={getExistingTasksForDrawer}
            schoolSchedule={schoolSchedule}
            schoolHolidays={schoolHolidays}
            studentGrade={students?.find((student) => student.id === selectedStudentId)?.grade}
            onSave={handleSaveDrawerTask}
            onClose={() => setDrawerState(null)}
          />
        </Suspense>
      ) : null}

      {deletingTask ? (
        <ConfirmationDialog
          title={`"${deletingTask.title}" silinsin mi?`}
          description="Bu görev bugünün planından kaldırılacak."
          confirmLabel="Sil"
          onConfirm={handleDeleteConfirmed}
          onCancel={() => setDeletingTask(null)}
        />
      ) : null}

      {durationPrompt}
      {completingTask ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <TaskCompletionFlow
            task={completingTask}
            studentId={selectedStudentId}
            onCompleted={() => refreshTasks({ checkGift: true })}
            onClose={() => {
              setCompletingTask(null)
              refreshTasks()
            }}
          />
        </Suspense>
      ) : null}

      {giftManagerOpen ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <GiftManagerModal
            studentId={selectedStudentId}
            studentName={students?.find((student) => student.id === selectedStudentId)?.fullName || ''}
            onClose={() => setGiftManagerOpen(false)}
          />
        </Suspense>
      ) : null}

      {answerSheetTask ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <TaskAnswerSheetModal
            task={answerSheetTask}
            lessonLabel={answerSheetTask.subject || 'Görev'}
            photoMode="view"
            studentId={selectedStudentId}
            canRegrade
            onClose={() => setAnswerSheetTask(null)}
            onSaved={(updatedTask) => {
              setTasks((prev) => prev.map((item) => (item.id === updatedTask.id ? updatedTask : item)))
              setAnswerSheetTask(updatedTask)
            }}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

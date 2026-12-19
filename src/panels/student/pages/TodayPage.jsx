import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../../../context/useAuth'
import { getTasksForDate, getTasksForDateRange, updateTask, patchTask, toggleSubGoal, rescheduleTask } from '../../../services/taskService'
import { getCheckIn } from '../../../services/checkInService'
import { addSession } from '../../../services/studySessionService'
import { addHomework } from '../../../services/homeworkService'
import { buildTeacherLessonTasksForDate, getTeacherLessonSchedule } from '../../../services/weeklyPlanService'
import { addCoachNote } from '../../../services/messageService'
import { todayISODate, addDaysISO } from '../../../utils/time'
import { getNextTask } from '../../../utils/taskSelectors'
import { isBacklogTask, isCompletedOnDate } from '../../../utils/backlogTasks'
import { isEndedPrivateLessonForToday } from '../../../utils/lessonTasks'
import { FOCUS_TASK_TYPES } from '../../../data/taskTypes'
import useVisiblePolling from '../../../hooks/useVisiblePolling'
import StudentWelcomeBanner from '../components/StudentWelcomeBanner'
import StudentStatsCards from '../components/StudentStatsCards'
import TaskListSection from '../components/TaskListSection'
import LoadingState from '../../shared/LoadingState'
import { TIMER_STOP_STATUSES, buildTimerStopUpdates, buildCompletionUpdates } from '../../shared/taskCompletion'
import { useBillingGate } from '../../../context/useBillingGate'
import useTaskDurationPrompt from '../components/useTaskDurationPrompt'
import useDailyGiftCelebration from '../../shared/useDailyGiftCelebration'
import DailyGiftCard from '../../shared/DailyGiftCard'

const SessionCompletionModal = lazy(() => import('../components/SessionCompletionModal'))
const RescheduleTaskModal = lazy(() => import('../components/RescheduleTaskModal'))
const AddHomeworkModal = lazy(() => import('../components/AddHomeworkModal'))
const StressSupportModal = lazy(() => import('../components/StressSupportModal'))
const BreathingExercise = lazy(() => import('../components/BreathingExercise'))
const TaskFocusScreen = lazy(() => import('../components/TaskFocusScreen'))

const date = todayISODate()
const STUDENT_SUPPORT_EVENT = 'student-support-requested'
const STUDENT_ENERGY_UPDATED_EVENT = 'student-energy-updated'
const PENDING_SUPPORT_KEY = 'student_support_pending'

// Veli panelindeki "Biriken Görev" ile aynı geriye dönük pencere (bkz. getBacklogTasks).
const BACKLOG_LOOKBACK_DAYS = 30

export default function TodayPage() {
  const { authUser } = useAuth()
  const { restricted: billingRestricted, promptPayment } = useBillingGate()
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [checkIn, setCheckIn] = useState(null)
  const [focusTaskId, setFocusTaskId] = useState(null)
  const [pendingSession, setPendingSession] = useState(null)
  const { askDuration, durationPrompt } = useTaskDurationPrompt()
  const [reschedulingTask, setReschedulingTask] = useState(null)
  const [showHomeworkModal, setShowHomeworkModal] = useState(false)
  const [showStressModal, setShowStressModal] = useState(false)
  const [showBreathing, setShowBreathing] = useState(false)
  const [banner, setBanner] = useState('')
  const [historyTasks, setHistoryTasks] = useState({})
  const [teacherLessonSchedule, setTeacherLessonSchedule] = useState([])

  const historyDays = useMemo(
    () => Array.from({ length: BACKLOG_LOOKBACK_DAYS }, (_, index) => addDaysISO(date, -(index + 1))),
    [],
  )

  // Bugünün görevleri, biriken (geçmiş 30 gün) görevler, öğretmen ders programı ve check-in
  // paralel çekilir; sayfa hepsi gelince tek seferde çizilir (sayılar sonradan zıplamasın diye).
  useEffect(() => {
    let ignore = false
    const from = historyDays.reduce((min, day) => (day < min ? day : min))
    const to = historyDays.reduce((max, day) => (day > max ? day : max))
    Promise.allSettled([
      getTasksForDate(date),
      getTasksForDateRange(from, to),
      getTeacherLessonSchedule(),
      getCheckIn(date),
    ]).then(([todayResult, rangeResult, scheduleResult, checkInResult]) => {
      if (ignore) return
      if (todayResult.status === 'fulfilled') setTasks(todayResult.value || [])
      if (rangeResult.status === 'fulfilled') {
        const map = {}
        historyDays.forEach((day) => {
          map[day] = []
        })
        ;(rangeResult.value || []).forEach((task) => {
          if (map[task.date]) map[task.date].push(task)
        })
        setHistoryTasks(map)
      }
      if (scheduleResult.status === 'fulfilled') setTeacherLessonSchedule(scheduleResult.value)
      if (checkInResult.status === 'fulfilled') setCheckIn(checkInResult.value)
      const failed = [todayResult, rangeResult, checkInResult].find((result) => result.status === 'rejected')
      if (failed) setLoadError(failed.reason?.message || 'Veriler yüklenemedi.')
      setLoading(false)
    })
    return () => {
      ignore = true
    }
  }, [historyDays])

  // Mola süresi dolduğunda backend'i sistem olarak otomatik tamamlar (bkz. autoCompleteExpiredBreaks);
  // burada periyodik yenileme yalnızca bu değişikliğin ekrana yansımasını sağlar.
  useVisiblePolling(() => {
    getTasksForDate(date).then(setTasks).catch(() => {})
  }, 30000)

  useEffect(() => {
    const handleSupportRequested = () => setShowStressModal(true)
    const handleEnergyUpdated = (event) => {
      if (event.detail?.checkIn) setCheckIn(event.detail.checkIn)
    }

    window.addEventListener(STUDENT_SUPPORT_EVENT, handleSupportRequested)
    window.addEventListener(STUDENT_ENERGY_UPDATED_EVENT, handleEnergyUpdated)

    let pendingSupportTimeout
    if (window.sessionStorage.getItem(PENDING_SUPPORT_KEY) === '1') {
      window.sessionStorage.removeItem(PENDING_SUPPORT_KEY)
      pendingSupportTimeout = window.setTimeout(handleSupportRequested, 0)
    }

    return () => {
      if (pendingSupportTimeout) window.clearTimeout(pendingSupportTimeout)
      window.removeEventListener(STUDENT_SUPPORT_EVENT, handleSupportRequested)
      window.removeEventListener(STUDENT_ENERGY_UPDATED_EVENT, handleEnergyUpdated)
    }
  }, [])

  /** Bir günün API sonucunu, o gün 'tasks' (bugün) ya da 'historyTasks' (ayın geçmiş günleri) neredeyse oraya yazar. */
  const applyDayResult = (dayDate, dayTasks) => {
    if (dayDate === date) {
      setTasks(dayTasks)
      return
    }
    setHistoryTasks((current) => {
      if (!historyDays.includes(dayDate)) return current
      return { ...current, [dayDate]: dayTasks }
    })
  }

  const listTasks = useMemo(
    () => [
      // Bekleyen gecikmiş görevler + tarihi bugün olmasa da bugün tamamlanan biriken görevler
      // ("Tamamlanan" sekmesi bugün kapatılanları da göstersin diye).
      ...historyDays.flatMap((day) =>
        (historyTasks[day] || []).filter((task) => isBacklogTask(task) || isCompletedOnDate(task, date)),
      ),
      ...buildTeacherLessonTasksForDate(teacherLessonSchedule, date),
      ...tasks,
    ].filter((task) => !isEndedPrivateLessonForToday(task, date)),
    [historyDays, historyTasks, teacherLessonSchedule, tasks],
  )

  useEffect(() => {
    if (!banner) return undefined
    const timeout = window.setTimeout(() => setBanner(''), 4000)
    return () => window.clearTimeout(timeout)
  }, [banner])

  // Günlük Hediye Kutusu: bugünün görevlerinin hepsi bitince kutu çıkar (bkz. useDailyGiftCelebration).
  const dailyGift = useDailyGiftCelebration({ tasks, date, studentName: authUser?.fullName || '', enabled: !loading })

  const focusTask = tasks.find((task) => task.id === focusTaskId) || null
  const nextTask = getNextTask(tasks)

  const isFocusType = (task) => FOCUS_TASK_TYPES.has(task.taskType) || task.taskType === 'gunluk-degerlendirme'

  const handleStart = async (task) => {
    if (isFocusType(task)) {
      if (task.status === 'bekliyor') {
        setTasks(await updateTask(date, task.id, { status: 'devam-ediyor' }))
      }
      setFocusTaskId(task.id)
    } else {
      setTasks(await updateTask(date, task.id, { status: 'devam-ediyor' }))
    }
  }

  const handleCompleteInline = async (task) => {
    try {
      const spentMinutes = await askDuration(task)
      applyDayResult(task.date, await updateTask(task.date, task.id, buildCompletionUpdates(task, { status: 'tamamlandi', spentMinutes })))
    } catch (err) {
      setLoadError(err.message || 'Görev tamamlanamadı.')
    }
  }

  const handleUndoComplete = async (task) => {
    try {
      applyDayResult(
        task.date,
        await updateTask(task.date, task.id, {
          status: 'bekliyor',
          completedAt: null,
          timerStartedAt: null,
          timerStoppedAt: null,
          timerElapsedSeconds: null,
        }),
      )
      setBanner('Görev tekrar yapılacaklara alındı.')
    } catch (err) {
      setLoadError(err.message)
    }
  }

  const handlePartialComplete = async (task) => {
    try {
      const spentMinutes = await askDuration(task)
      applyDayResult(task.date, await updateTask(task.date, task.id, buildCompletionUpdates(task, { status: 'kismen-tamamlandi', spentMinutes })))
    } catch (err) {
      setLoadError(err.message || 'Görev güncellenemedi.')
    }
  }

  const handleHelp = async (task) => {
    try {
      applyDayResult(task.date, await updateTask(task.date, task.id, { status: 'yardim-bekliyor' }))
      setShowStressModal(true)
    } catch (err) {
      setLoadError(err.message || 'Görev güncellenemedi.')
    }
  }

  const handleAnswerSheetSaved = async (updatedTask) => {
    try {
      let finalTask = updatedTask
      const timerUpdates = TIMER_STOP_STATUSES.has(updatedTask.status)
        ? buildTimerStopUpdates(updatedTask, updatedTask.completedAt || new Date().toISOString())
        : {}
      if (Object.keys(timerUpdates).length > 0) {
        finalTask = await patchTask(updatedTask.id, timerUpdates)
      }

      const replaceWithFinalTask = (list) => list.map((task) => (task.id === finalTask.id ? finalTask : task))
      if (finalTask.date === date) {
        setTasks(replaceWithFinalTask)
        return
      }
      setHistoryTasks((current) => {
        if (!historyDays.includes(finalTask.date)) return current
        return { ...current, [finalTask.date]: replaceWithFinalTask(current[finalTask.date] || []) }
      })
    } catch (err) {
      setLoadError(err.message)
    }
  }

  const handleSaveReadingProgress = async (task, payload) => {
    try {
      applyDayResult(
        task.date,
        await updateTask(task.date, task.id, buildCompletionUpdates(task, {
          completedPageCount: payload.completedPageCount,
          currentPageNumber: payload.currentPageNumber,
          spentMinutes: payload.spentMinutes,
          status: payload.status,
        })),
      )
    } catch (err) {
      setLoadError(err.message || 'İlerleme kaydedilemedi.')
    }
  }

  const handleSaveQuestionCount = async (task, payload) => {
    try {
      applyDayResult(
        task.date,
        await updateTask(task.date, task.id, buildCompletionUpdates(task, {
          completedQuestionCount: payload.completedQuestionCount,
          spentMinutes: payload.spentMinutes,
          status: payload.status,
        })),
      )
    } catch (err) {
      setLoadError(err.message || 'İlerleme kaydedilemedi.')
    }
  }

  // Göreve başlama saati notu (HH:MM ya da null). Hata kart içinde gösterilsin diye fırlatılır.
  const handleSaveStartTime = async (task, actualStartTime) => {
    applyDayResult(task.date, await updateTask(task.date, task.id, { actualStartTime }))
  }

  const handleSaveNotes = async (task, notes) => {
    const updatedTasks = await updateTask(task.date, task.id, { notes })
    applyDayResult(task.date, updatedTasks)
    return updatedTasks.find((item) => item.id === task.id) || { ...task, notes }
  }

  const handleConfirmReschedule = async ({ newDate, newTime, reason }) => {
    const sourceDate = reschedulingTask.date
    const { sourceTasks, targetTasks } = await rescheduleTask(sourceDate, reschedulingTask.id, { newDate, newTime, reason })
    applyDayResult(sourceDate, sourceTasks)
    if (newDate !== sourceDate) applyDayResult(newDate, targetTasks)
    setReschedulingTask(null)
    setBanner('Görev taşındı. Kaybolmadı, yeni zamanında seni bekliyor.')
  }

  const handleToggleSubGoal = async (index) => {
    if (!focusTaskId) return
    setTasks(await toggleSubGoal(date, focusTaskId, index))
  }

  const handleFinishSession = ({ completedQuestionCount, stuckNote }) => {
    const task = focusTask
    setFocusTaskId(null)
    setPendingSession({ task, completedQuestionCount, stuckNote })
  }

  const handleSaveSession = async (payload) => {
    const { task, stuckNote } = pendingSession
    // Sayaç kaldırıldı: süre en sonda isteğe bağlı olarak dakika cinsinden sorulur.
    const spentMinutes = await askDuration(task)
    const elapsedSeconds = (Number(spentMinutes) || 0) * 60
    setTasks(
      await updateTask(date, task.id, buildCompletionUpdates(task, {
        completedQuestionCount: payload.completedQuestionCount,
        correctCount: payload.correctCount,
        wrongCount: payload.wrongCount,
        blankCount: payload.blankCount,
        difficulty: payload.difficulty,
        emotion: payload.emotion,
        notes: payload.note,
        status: payload.status,
        spentMinutes,
      })),
    )
    await addSession({
      taskId: task.id,
      startedAt: new Date(Date.now() - elapsedSeconds * 1000).toISOString(),
      endedAt: new Date().toISOString(),
      durationMinutes: Math.round(elapsedSeconds / 60),
      completedQuestionCount: payload.completedQuestionCount,
      correctCount: payload.correctCount,
      wrongCount: payload.wrongCount,
      blankCount: payload.blankCount,
      difficultyRating: payload.difficulty,
      emotion: payload.emotion,
      note: payload.note || stuckNote,
    })
  }

  const handleSubmitReflection = async (answers) => {
    setTasks(
      await updateTask(date, focusTaskId, buildCompletionUpdates(focusTask, {
        status: 'tamamlandi',
        reflectionAnswers: answers,
      })),
    )
    setFocusTaskId(null)
  }

  const handleSaveHomework = async (payload) => {
    await addHomework(payload)
    setShowHomeworkModal(false)
    setBanner('Ödevini planladın. Artık hepsini aklında tutmak zorunda değilsin.')
  }

  const handleStressOption = async (optionId) => {
    setShowStressModal(false)

    if (optionId === 'breathe') {
      setShowBreathing(true)
      return
    }

    if (optionId === 'break') {
      setBanner('5 dakikalık dinlenme zamanın başladı.')
      return
    }

    if (optionId === 'shrink-plan') {
      const target = tasks.find(
        (task) => task.id === nextTask?.id && task.targetQuestionCount,
      )
      if (target) {
        const reduced = Math.max(5, Math.floor(target.targetQuestionCount / 2))
        setTasks(await updateTask(date, target.id, { targetQuestionCount: reduced }))
        setBanner(`${target.targetQuestionCount} soru yerine önce ${reduced} soruyla başlamak ister misin?`)
      } else {
        setBanner('Şu an küçültülecek bir hedef bulunamadı. Velinden planını güncellemesini isteyebilirsin.')
      }
      return
    }

    if (optionId === 'easy-task') {
      const easiest = [...tasks]
        .filter((task) => task.status === 'bekliyor' && isFocusType(task))
        .sort((a, b) => a.durationMinutes - b.durationMinutes)[0]
      if (easiest) {
        handleStart(easiest)
      } else {
        setBanner('Şu an kolay bir görev bulunamadı.')
      }
      return
    }

    if (optionId === 'note-coach') {
      await addCoachNote(`Yardıma ihtiyacım var: ${nextTask?.title || 'genel destek'}`)
      setBanner('Öğretmenine not bırakıldı.')
    }
  }

  if (loading) {
    return <LoadingState label="Bugünkü plan yükleniyor..." />
  }

  return (
    <div className="mx-auto flex w-full max-w-[1480px] flex-col gap-4">
      <StudentWelcomeBanner studentId={authUser?.id} studentName={authUser?.fullName || ''} grade={authUser?.grade} tasks={listTasks} studyTasks={tasks} checkIn={checkIn} />
      <StudentStatsCards tasks={listTasks} />

      {loadError ? (
        <div className="rounded-xl bg-panel-accent-soft px-4 py-3 text-base text-panel-warm">{loadError}</div>
      ) : null}

      {banner ? (
        <div className="rounded-xl border border-student-theme-primary/20 bg-student-theme-soft px-4 py-3 text-base text-panel-text" role="status">
          {banner}
        </div>
      ) : null}

      {dailyGift.claim && dailyGift.claim.date === date ? (
        <DailyGiftCard claim={dailyGift.claim} audience="student" onShow={dailyGift.showCelebration} />
      ) : null}

      <div className="flex flex-col gap-5">
        <div className="order-1 md:order-none">
          <TaskListSection
            tasks={listTasks}
            onComplete={handleCompleteInline}
            onUndoComplete={handleUndoComplete}
            onPartialComplete={handlePartialComplete}
            onReschedule={(task) => setReschedulingTask(task)}
            onHelp={handleHelp}
            onAnswerSheetSaved={handleAnswerSheetSaved}
            onSaveReadingProgress={handleSaveReadingProgress}
            onSaveQuestionCount={handleSaveQuestionCount}
            onSaveNotes={handleSaveNotes}
            onSaveStartTime={handleSaveStartTime}
          />
        </div>
      </div>

      {focusTask ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <TaskFocusScreen
            task={focusTask}
            onClose={() => setFocusTaskId(null)}
            onFinishSession={handleFinishSession}
            onToggleSubGoal={handleToggleSubGoal}
            onSubmitReflection={handleSubmitReflection}
            onOpenHomeworkModal={() => (billingRestricted ? promptPayment() : setShowHomeworkModal(true))}
          />
        </Suspense>
      ) : null}

      {pendingSession ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <SessionCompletionModal
            task={pendingSession.task}
            initialCompletedQuestionCount={pendingSession.completedQuestionCount}
            onSave={handleSaveSession}
            onClose={() => setPendingSession(null)}
          />
        </Suspense>
      ) : null}

      {durationPrompt}
      {dailyGift.celebrationElement}

      {reschedulingTask ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <RescheduleTaskModal
            task={reschedulingTask}
            onConfirm={handleConfirmReschedule}
            onClose={() => setReschedulingTask(null)}
          />
        </Suspense>
      ) : null}

      {showHomeworkModal ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <AddHomeworkModal onSave={handleSaveHomework} onClose={() => setShowHomeworkModal(false)} />
        </Suspense>
      ) : null}

      {showStressModal ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <StressSupportModal onSelectOption={handleStressOption} onClose={() => setShowStressModal(false)} />
        </Suspense>
      ) : null}

      {showBreathing ? <Suspense fallback={<LoadingState label="Yükleniyor..." />}><BreathingExercise onClose={() => setShowBreathing(false)} /></Suspense> : null}
    </div>
  )
}

import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, History, Image as ImageIcon, ImageOff, Pencil, ScanLine, Search, Timer, X } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { getWrongQuestions } from '../../services/wrongQuestionService'
import { matchesMissingPhotoHistory } from '../../utils/studyHistoryPhotoFilter'
import { getStudyHistory } from '../../services/studyHistoryService'
import { patchTask } from '../../services/taskService'
import { authRequest } from '../../services/authClient'
import { verifyMistakePhotoQuestionNumber } from '../../services/mistakePhotoService'
import LoadingState from './LoadingState'
import EmptyState from './EmptyState'
import ManualOpticalAnswerModal from './ManualOpticalAnswerModal'
import TaskDurationPrompt from '../student/components/TaskDurationPrompt'
import { TASK_TYPES } from '../../data/taskTypes'

const TaskAnswerSheetModal = lazy(() => import('../student/components/TaskAnswerSheetModal'))

const PAGE_SIZE = 100

const DATE_FMT = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' })
const TIME_FMT = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' })

function parseDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function pageRange(item) {
  if (item.pageStart == null) return ''
  if (item.pageEnd != null && item.pageEnd !== item.pageStart) return `s. ${item.pageStart}-${item.pageEnd}`
  return `s. ${item.pageStart}`
}

// Satırın "görev tipi" etiketi: görev kaynaklıysa görev türü, Kitaplık'tan elle girilmişse "Kitaplık".
function typeLabel(item) {
  if (item.source === 'manual') return 'Kitaplık'
  return TASK_TYPES[item.taskType]?.label || 'Soru Bankası Ödevi'
}

function successTone(percent) {
  if (percent < 70) return 'bg-panel-red-soft text-panel-red'
  if (percent <= 85) return 'bg-amber-100 text-amber-700'
  return 'bg-emerald-100 text-emerald-700'
}

const lower = (value) => String(value ?? '').toLocaleLowerCase('tr')

function withStudent(path, studentId) {
  if (!studentId) return path
  return `${path}${path.includes('?') ? '&' : '?'}studentId=${encodeURIComponent(studentId)}`
}

// Bir manuel tamamlama satırı için ManualOpticalAnswerModal'ı besleyen sarmalayıcı:
// hata defteri fotoğraflarını çeker ve optik/foto kaydetme uçlarını bağlar.
function ManualAnswersModal({ item, studentId, onClose, onSaved }) {
  const [initialPhotos, setInitialPhotos] = useState({})

  useEffect(() => {
    let ignore = false
    if (!item.resourceBookId) return undefined
    authRequest(withStudent(`/api/panel/wrong-questions?resourceBookId=${item.resourceBookId}`, studentId))
      .then((data) => {
        if (ignore) return
        const map = {}
        for (const wq of data.wrongQuestions || []) {
          if (wq.testId === item.testId && wq.hasPhoto) map[wq.questionNumber] = true
        }
        setInitialPhotos(map)
      })
      .catch(() => {})
    return () => {
      ignore = true
    }
  }, [item.resourceBookId, item.testId, studentId])

  const test = {
    id: item.testId,
    name: item.testName,
    topicName: item.topicName,
    questionCount: item.questionCount,
    hasAnswerKey: true,
    completionSource: 'manual',
    correctCount: item.correct,
    wrongCount: item.wrong,
    blankCount: item.blank,
    manualAnswers: item.manualAnswers || {},
  }

  return (
    <ManualOpticalAnswerModal
      test={test}
      onClose={onClose}
      onSaved={(testId, updates) => onSaved(updates)}
      submitAnswers={(answers) =>
        authRequest(withStudent(`/api/panel/resource-book-topic-tests/${item.testId}/optical-completion`, studentId), {
          method: 'PUT',
          body: JSON.stringify({ answers }),
        })
      }
      submitPhoto={(orderNo, dataUrl) =>
        authRequest(withStudent(`/api/panel/resource-book-topic-tests/${item.testId}/mistakes/${orderNo}`, studentId), {
          method: 'PUT',
          body: JSON.stringify({ photo: dataUrl }),
        })
      }
      verifyQuestionNumber={(orderNo, dataUrl) => verifyMistakePhotoQuestionNumber(dataUrl, Number(orderNo))}
      initialPhotos={initialPhotos}
    />
  )
}

function ViewAnswersButton({ item, onClick }) {
  if (!item.canViewAnswers) return <span className="text-xs text-panel-text-muted">—</span>
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold text-panel-blue transition-colors hover:bg-panel-blue-soft/50"
    >
      <ScanLine size={14} aria-hidden="true" />
      Cevapları Gör
    </button>
  )
}

function formatSpentTime(seconds) {
  if (!seconds || seconds <= 0) return ''
  const totalMinutes = Math.max(1, Math.round(seconds / 60))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (!hours) return `${minutes} dk`
  return minutes ? `${hours} sa ${minutes} dk` : `${hours} sa`
}

// Görev süresi + düzenleme kalemi. Süre görev başınadır; teste bağlı olmayan (manuel optik)
// satırlarda görev olmadığından düzenlenemez.
function SpentTimeControl({ item, onEdit, compact = false }) {
  const label = formatSpentTime(item.spentSeconds)
  const canEdit = item.source === 'task' && Boolean(item.taskId)
  if (!canEdit) return <span className="text-xs text-panel-text-muted/60">—</span>
  return (
    <button
      type="button"
      onClick={onEdit}
      title={label ? 'Süreyi düzenle (görevin toplam süresi)' : 'Süre ekle'}
      aria-label={label ? `Süre ${label}, düzenle` : 'Süre ekle'}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-xs font-semibold transition-colors hover:bg-panel-blue-soft/50 ${
        label ? 'text-panel-text' : 'text-panel-text-muted'
      }`}
    >
      {compact ? <Timer size={13} aria-hidden="true" /> : null}
      {label || 'Ekle'}
      <Pencil size={11} className="text-panel-text-muted" aria-hidden="true" />
    </button>
  )
}

function NumCell({ value, className = '' }) {
  return <td className={`px-2 py-3 text-center text-sm tabular-nums ${className}`}>{value}</td>
}

// Yanlış/boş sorusu olan bir çalışmada hata görseli var mı yok mu — sade, metinsiz ikon.
// null (uygun değil: hata yok / teste bağlı değil) → soluk tire.
function PhotoStatusIcon({ status }) {
  if (status === 'uploaded') {
    return <ImageIcon size={16} className="mx-auto text-emerald-600" aria-label="Hata görseli yüklendi" />
  }
  if (status === 'missing') {
    return <ImageOff size={16} className="mx-auto text-amber-500" aria-label="Hata görseli yüklenmedi" />
  }
  return <span className="text-panel-text-muted/30" aria-hidden="true">–</span>
}

function DateTimeCell({ value }) {
  const date = parseDate(value)
  return (
    <td className="whitespace-nowrap px-4 py-3">
      <div className="text-sm font-medium text-panel-text">{date ? DATE_FMT.format(date) : '—'}</div>
      <div className="text-xs text-panel-text-muted">{date ? TIME_FMT.format(date) : ''}</div>
    </td>
  )
}

function StudyHistoryRow({ item, onOpen, onEditDuration }) {
  const pages = pageRange(item)
  return (
    <tr className="border-b border-panel-border/50 last:border-0 hover:bg-panel-blue-soft/20">
      <DateTimeCell value={item.occurredAt} />
      <td className="px-4 py-3">
        <div className="text-sm text-panel-text">{item.subjectName || '—'}</div>
        <div className="text-xs text-panel-text-muted">{typeLabel(item)}</div>
      </td>
      <td className="px-4 py-3">
        {item.publisherName ? (
          <div className="text-[11px] font-medium uppercase tracking-wide text-panel-text-muted">{item.publisherName}</div>
        ) : null}
        <div className="text-sm font-medium text-panel-text">{item.resourceBookName || '—'}</div>
      </td>
      <td className="px-4 py-3">
        <div className="text-sm font-semibold text-panel-text">
          {item.testName}
          {pages ? <span className="font-normal text-panel-text-muted"> ({pages})</span> : null}
        </div>
        {item.topicName ? <div className="text-xs text-panel-text-muted">{item.topicName}</div> : null}
      </td>
      <NumCell value={item.questionCount} className="text-panel-text-muted" />
      <NumCell value={item.correct} className="font-semibold text-emerald-600" />
      <NumCell value={item.wrong} className="font-semibold text-panel-red" />
      <NumCell value={item.blank} className="text-panel-text-muted" />
      <td className="px-2 py-3 text-center">
        <PhotoStatusIcon status={item.mistakePhotoStatus} />
      </td>
      <td className="px-2 py-3 text-center">
        <SpentTimeControl item={item} onEdit={onEditDuration} />
        {item.actualStartTime ? (
          <div className="text-[10px] text-panel-text-muted" title="Öğrencinin not ettiği başlangıç saati">
            Başl. {item.actualStartTime}
          </div>
        ) : null}
      </td>
      <td className="px-3 py-3 text-center">
        <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${successTone(item.successRate)}`}>
          %{item.successRate}
        </span>
      </td>
      <td className="px-3 py-3 text-right">
        <ViewAnswersButton item={item} onClick={onOpen} />
      </td>
    </tr>
  )
}

function StudyHistoryCard({ item, onOpen, onEditDuration }) {
  const date = parseDate(item.occurredAt)
  const pages = pageRange(item)
  return (
    <article className="rounded-xl border border-panel-border bg-panel-surface p-3.5 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-panel-text-muted">
            {date ? `${DATE_FMT.format(date)} · ${TIME_FMT.format(date)}` : '—'}
          </p>
          <p className="mt-0.5 text-[11px] font-semibold uppercase tracking-wide text-panel-blue">
            {[item.subjectName, typeLabel(item)].filter(Boolean).join(' · ')}
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${successTone(item.successRate)}`}>
          %{item.successRate}
        </span>
      </div>
      <p className="mt-2 text-sm font-bold leading-snug text-panel-text">
        {item.testName}
        {pages ? <span className="font-normal text-panel-text-muted"> ({pages})</span> : null}
      </p>
      <p className="mt-0.5 text-xs text-panel-text-muted">
        {[item.publisherName, item.resourceBookName].filter(Boolean).join(' · ') || '—'}
      </p>
      {item.topicName ? <p className="text-xs text-panel-text-muted">{item.topicName}</p> : null}
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold tabular-nums">
          <span className="text-panel-text-muted">{item.questionCount} soru</span>
          <span className="text-emerald-600">{item.correct} D</span>
          <span className="text-panel-red">{item.wrong} Y</span>
          <span className="text-panel-text-muted">{item.blank} B</span>
          {item.mistakePhotoStatus ? <PhotoStatusIcon status={item.mistakePhotoStatus} /> : null}
          {item.source === 'task' ? <SpentTimeControl item={item} onEdit={onEditDuration} compact /> : null}
          {item.actualStartTime ? <span className="font-normal text-panel-text-muted">Başl. {item.actualStartTime}</span> : null}
        </div>
        <ViewAnswersButton item={item} onClick={onOpen} />
      </div>
    </article>
  )
}

/**
 * Çalışma Geçmişi listesi + arama/sayfalama + "Cevapları Gör" akışı. Veli ve öğrenci panelinde ortak.
 * @param {string} [studentId] Veli oturumunda seçili çocuk; öğrenci oturumunda verilmez.
 * @param {'view' | 'edit'} [photoMode] Görev cevap kağıdında fotoğraf modu.
 * @param {boolean} [canRegrade] Veli görev optiğini yeniden değerlendirebilir.
 */
export default function StudyHistoryView({ studentId, photoMode = 'edit', canRegrade = false }) {
  // { id, data } — hangi çocuğun listesi yüklü. reloadKey ile sessiz yenilemede (cevap kağıdı
  // kaydından sonra) eski satırlar ekranda kalır; aksi halde açık modal da unmount olurdu.
  const [loaded, setLoaded] = useState(null)
  const [failed, setFailed] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [activeItem, setActiveItem] = useState(null)
  const [durationItem, setDurationItem] = useState(null)
  const [search, setSearch] = useState('')
  const [subject, setSubject] = useState('')
  const [onlyMissingPhoto, setOnlyMissingPhoto] = useState(false)
  const [page, setPage] = useState(1)

  const [searchParams, setSearchParams] = useSearchParams()
  const completedOn = searchParams.get('completedOn') || ''
  const taskIdsParam = searchParams.get('taskIds') || ''
  const fromTodayMissing = Boolean(completedOn && searchParams.get('missingPhotos') === '1')
  const studentKey = studentId || ''

  useEffect(() => {
    let ignore = false
    Promise.all([getStudyHistory(studentId), fromTodayMissing ? getWrongQuestions(studentId) : Promise.resolve({ wrongQuestions: [] })])
      .then(([data, { wrongQuestions }]) => {
        if (ignore) return
        setLoaded({ id: studentKey, data, photos: wrongQuestions })
        setFailed(null)
      })
      .catch((err) => {
        if (ignore) return
        setFailed({ id: studentKey, message: err.message })
      })
    return () => {
      ignore = true
    }
  }, [studentId, studentKey, reloadKey, fromTodayMissing])

  const refresh = () => setReloadKey((k) => k + 1)

  const items = loaded?.id === studentKey ? loaded.data : null
  const error = failed?.id === studentKey ? failed.message : ''

  const subjects = useMemo(() => {
    if (!items) return []
    return Array.from(new Set(items.map((it) => it.subjectName).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b, 'tr'),
    )
  }, [items])

  // Uyarı bandı yalnızca "var/yok" ilişkisi: backend her satıra missingMistakePhoto işaretledi,
  // burada sadece böyle bir satır var mı diye bakıyoruz (sayım ucuz, ~birkaç yüz satır).
  const missingPhotoCount = useMemo(
    () => (items ? items.reduce((n, it) => (it.mistakePhotoStatus === 'missing' ? n + 1 : n), 0) : 0),
    [items],
  )
  // Eksik görsel kalmayınca (ör. son fotoğraf yüklenince) filtre kendiliğinden pasifleşir.
  const missingFilterActive = onlyMissingPhoto && missingPhotoCount > 0

  const filtered = useMemo(() => {
    if (!items) return []
    const q = lower(search).trim()
    return items.filter((it) => {
      if (fromTodayMissing && !matchesMissingPhotoHistory(it, {
        completedOn, taskIds: taskIdsParam.split(',').filter(Boolean),
      }, loaded.photos)) return false
      if (subject && it.subjectName !== subject) return false
      if (missingFilterActive && it.mistakePhotoStatus !== 'missing') return false
      if (!q) return true
      return [
        it.testName,
        it.topicName,
        it.resourceBookName,
        it.publisherName,
        it.subjectName,
        typeLabel(it),
        it.pageStart != null ? String(it.pageStart) : '',
        it.pageEnd != null ? String(it.pageEnd) : '',
      ].some((field) => lower(field).includes(q))
    })
  }, [items, search, subject, missingFilterActive, fromTodayMissing, completedOn, taskIdsParam, loaded])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const totals = useMemo(
    () =>
      filtered.reduce(
        (acc, item) => {
          acc.correct += item.correct
          acc.wrong += item.wrong
          acc.blank += item.blank
          acc.questions += item.questionCount
          // Süre görev başına: çok testli görevin satırlarında tekrar saymamak için görev kimliğiyle tekille.
          if (item.taskId && item.spentSeconds && !acc.timedTasks.has(item.taskId)) {
            acc.timedTasks.add(item.taskId)
            acc.seconds += item.spentSeconds
          }
          return acc
        },
        { correct: 0, wrong: 0, blank: 0, questions: 0, seconds: 0, timedTasks: new Set() },
      ),
    [filtered],
  )

  const resetPage = () => setPage(1)
  const toggleMissingPhoto = () => {
    setOnlyMissingPhoto((v) => !v)
    resetPage()
  }

  if (error && !items) {
    return <div className="rounded-xl bg-panel-accent-soft px-4 py-3 text-base text-panel-warm">{error}</div>
  }

  if (items === null) {
    return <LoadingState label="Çalışma geçmişi yükleniyor..." />
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="Henüz çözülmüş test yok"
        description="Bir testin optik sonucu kaydedildiğinde burada tarih sırasıyla görünecek."
      />
    )
  }

  const taskItem = activeItem?.source === 'task' ? activeItem : null
  const manualItem = activeItem?.source === 'manual' ? activeItem : null
  const rangeStart = filtered.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1
  const rangeEnd = Math.min(safePage * PAGE_SIZE, filtered.length)

  return (
    <>
      <div className="flex flex-col gap-4">
        {fromTodayMissing ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-panel-border bg-panel-surface-soft px-4 py-3 text-sm text-panel-text">
            <span>{completedOn} tarihinde tamamlanan · Hata görseli eksik çalışmalar</span>
            <button type="button" className="text-xs font-semibold underline underline-offset-4" onClick={() => {
              const next = new URLSearchParams(searchParams)
              next.delete('completedOn'); next.delete('missingPhotos'); next.delete('taskIds')
              setSearchParams(next); resetPage()
            }}>Filtreyi kaldır</button>
          </div>
        ) : null}
        {/* Araç çubuğu: arama + ders filtresi */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search
              size={16}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-panel-text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                resetPage()
              }}
              placeholder="Test, konu, kaynak veya yayınevi ara..."
              className="h-10 w-full rounded-xl border border-panel-border bg-panel-surface pl-9 pr-9 text-sm text-panel-text outline-none focus:border-panel-blue focus:ring-2 focus:ring-panel-blue/10"
            />
            {search ? (
              <button
                type="button"
                aria-label="Aramayı temizle"
                onClick={() => {
                  setSearch('')
                  resetPage()
                }}
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-panel-text-muted hover:bg-panel-surface-soft hover:text-panel-text"
              >
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <select
            value={subject}
            onChange={(event) => {
              setSubject(event.target.value)
              resetPage()
            }}
            aria-label="Derse göre filtrele"
            className="h-10 shrink-0 rounded-xl border border-panel-border bg-panel-surface px-3 text-sm font-medium text-panel-text sm:w-52"
          >
            <option value="">Tüm dersler</option>
            {subjects.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>

        {/* Yanlış/boş sorusu olup hiç hata görseli yüklenmemiş çalışma varsa uyarı bandı. */}
        {missingPhotoCount > 0 && !fromTodayMissing ? (
          <div className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <ImageOff size={18} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
              <p className="text-sm text-amber-800">
                <span className="font-semibold">{missingPhotoCount} çalışmada</span> yanlış veya boş soru var ama
                hata görseli yüklenmemiş. Bu soruların fotoğrafını ekleyip hata defterine düşür.
              </p>
            </div>
            <button
              type="button"
              onClick={toggleMissingPhoto}
              className="shrink-0 self-start rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-700 sm:self-auto"
            >
              {missingFilterActive ? 'Filtreyi kaldır' : 'Eksik olanları göster'}
            </button>
          </div>
        ) : null}

        <p className="text-sm text-panel-text-muted">
          {filtered.length} test · {totals.questions} soru ·{' '}
          <span className="font-semibold text-emerald-600">{totals.correct} doğru</span> ·{' '}
          <span className="font-semibold text-panel-red">{totals.wrong} yanlış</span> ·{' '}
          <span className="font-semibold text-panel-text-muted">{totals.blank} boş</span>
          {totals.seconds > 0 ? <> · <span className="font-semibold text-panel-text">{formatSpentTime(totals.seconds)} çalışma</span></> : null}
        </p>

        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-panel-border bg-panel-surface px-4 py-10 text-center text-sm text-panel-text-muted">
            {missingFilterActive
              ? 'Bu filtreyle eşleşen çalışma bulunamadı.'
              : 'Aramayla eşleşen test bulunamadı.'}
          </div>
        ) : (
          <>
            {/* Mobil: kart listesi */}
            <div className="grid gap-3 md:hidden">
              {pageItems.map((item) => (
                <StudyHistoryCard key={item.key} item={item} onOpen={() => setActiveItem(item)} onEditDuration={() => setDurationItem(item)} />
              ))}
            </div>

            {/* Masaüstü: tablo */}
            <div className="hidden min-w-0 overflow-hidden rounded-2xl border border-panel-border bg-panel-surface shadow-sm md:block">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1060px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-panel-border bg-panel-surface-soft text-[11px] font-semibold uppercase tracking-wide text-panel-text-muted">
                      <th className="px-4 py-3 font-semibold">Tarih · Saat</th>
                      <th className="px-4 py-3 font-semibold">Ders</th>
                      <th className="px-4 py-3 font-semibold">Yayınevi · Kaynak</th>
                      <th className="px-4 py-3 font-semibold">Test</th>
                      <th className="px-2 py-3 text-center font-semibold">Soru</th>
                      <th className="px-2 py-3 text-center font-semibold">D</th>
                      <th className="px-2 py-3 text-center font-semibold">Y</th>
                      <th className="px-2 py-3 text-center font-semibold">B</th>
                      <th className="px-2 py-3 text-center font-semibold">Görsel</th>
                      <th className="px-2 py-3 text-center font-semibold">Süre</th>
                      <th className="px-3 py-3 text-center font-semibold">Başarı</th>
                      <th className="px-3 py-3 text-right font-semibold">Cevaplar</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((item) => (
                      <StudyHistoryRow key={item.key} item={item} onOpen={() => setActiveItem(item)} onEditDuration={() => setDurationItem(item)} />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Sayfalama */}
            {totalPages > 1 ? (
              <div className="flex flex-col items-center justify-between gap-2 sm:flex-row">
                <p className="text-xs text-panel-text-muted">
                  {filtered.length} kayıttan {rangeStart}–{rangeEnd} arası
                </p>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={safePage <= 1}
                    className="flex h-9 items-center gap-1 rounded-lg border border-panel-border px-3 text-sm font-medium text-panel-text hover:bg-panel-surface-soft disabled:opacity-40"
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                    Önceki
                  </button>
                  <span className="px-2 text-sm font-medium text-panel-text-muted">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={safePage >= totalPages}
                    className="flex h-9 items-center gap-1 rounded-lg border border-panel-border px-3 text-sm font-medium text-panel-text hover:bg-panel-surface-soft disabled:opacity-40"
                  >
                    Sonraki
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {taskItem ? (
        <Suspense fallback={<LoadingState label="Yükleniyor..." />}>
          <TaskAnswerSheetModal
            task={{
              id: taskItem.taskId,
              title: taskItem.taskTitle || taskItem.testName,
              subject: taskItem.subjectName,
              notes: '',
            }}
            lessonLabel={taskItem.subjectName || taskItem.resourceBookName || 'Görev'}
            photoMode={photoMode}
            studentId={studentId}
            canRegrade={canRegrade}
            onClose={() => { setActiveItem(null); refresh() }}
            onSaved={() => refresh()}
          />
        </Suspense>
      ) : null}

      {durationItem ? (
        <TaskDurationPrompt
          title="Görev süresi"
          description={`${durationItem.taskTitle || durationItem.testName} için çalışma süresini dakika olarak gir.`}
          initialMinutes={durationItem.spentSeconds ? Math.max(1, Math.round(durationItem.spentSeconds / 60)) : null}
          onSubmit={async (minutes) => {
            await patchTask(durationItem.taskId, { timerElapsedSeconds: minutes * 60 }, studentId)
            setDurationItem(null)
            refresh()
          }}
          onClear={async () => {
            await patchTask(durationItem.taskId, { timerElapsedSeconds: null }, studentId)
            setDurationItem(null)
            refresh()
          }}
          onSkip={() => setDurationItem(null)}
        />
      ) : null}

      {manualItem ? (
        <ManualAnswersModal
          item={manualItem}
          studentId={studentId}
          onClose={() => { setActiveItem(null); refresh() }}
          onSaved={() => refresh()}
        />
      ) : null}
    </>
  )
}

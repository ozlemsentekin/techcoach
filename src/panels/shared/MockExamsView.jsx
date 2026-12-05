import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  ImagePlus,
  LayoutGrid,
  Loader2,
  Pencil,
  Plus,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import PageHeader from '../layout/PageHeader'
import LoadingState from './LoadingState'
import EmptyState from './EmptyState'
import Button from '../ui/Button'
import ConfirmationDialog from './ConfirmationDialog'
import { cn } from '../ui/utils'
import { cachedGet } from '../../services/authClient'
import { useAuth } from '../../context/useAuth'
import { todayISODate } from '../../utils/time'
import MistakePhotoCaptureModal from '../student/components/MistakePhotoCaptureModal'
import MockExamTopicAnalysis from './MockExamTopicAnalysis'
import MockExamGrowthSummary from './MockExamGrowthSummary'
import {
  BRANS_QUESTION_COUNT,
  EXAM_MOODS,
  EXPERIENCE_TAGS,
  GENEL_DENEME_TEMPLATE,
  MAX_ETUT_QUESTIONS,
  MOCK_EXAM_EXPERIENCE_LEARNING_NOTE_MAX,
  MOCK_EXAM_EXPERIENCE_NEXT_ACTION_MAX,
  MOCK_EXAM_KINDS,
  PREVIOUS_ACTION_REVIEW_OPTIONS,
  computeNet,
  examMoodMeta,
  experienceTagLabel,
  gradeEightSubjects,
  matchSubjectId,
  mockExamKindLabel,
  previousActionReviewLabel,
} from './mockExamConfig'

const DATE_FMT = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' })

function formatExamDate(value) {
  if (!value) return 'Tarihsiz'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : DATE_FMT.format(date)
}

// Puan/sıra/ortalama alanı boş string veya sayı-olmayan bir şey ise gönderilmez (undefined) —
// sunucu tarafı bunu "alan girilmedi" olarak yorumlar, mevcut değeri sıfırlamaz.
function toNumOrUndef(text) {
  if (text === '' || text == null) return undefined
  const n = Number(text)
  return Number.isFinite(n) ? n : undefined
}

function successTone(percent) {
  if (percent >= 85) return 'bg-panel-green-soft text-panel-green'
  if (percent >= 60) return 'bg-panel-yellow-soft text-panel-yellow'
  return 'bg-panel-red-soft text-panel-red'
}

function StatPill({ label, value, tone, className }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums',
        tone || 'bg-panel-surface-soft text-panel-text-muted',
        className,
      )}
    >
      <span className="font-medium opacity-70">{label}</span>
      {value}
    </span>
  )
}

const KIND_ICONS = { brans: FileCheck2, genel: LayoutGrid, etut: Timer }

const FIELD_CLASS =
  'w-full rounded-xl border border-panel-border bg-white p-3 text-base text-panel-text shadow-sm outline-none transition-colors focus:border-panel-blue focus:ring-2 focus:ring-panel-blue-soft'

// Sadece rakam kabul eden, baştaki sıfırları yiyen sayı girişi ("028" yazılamaz).
// value 0 iken placeholder görünür (alan adı soluk yazıyla input içinde durur).
function NumberField({ value, onChange, max, className, placeholder = '0', ...props }) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={value === 0 ? '' : String(value)}
      placeholder={placeholder}
      onChange={(event) => {
        const digits = event.target.value.replace(/[^0-9]/g, '')
        let next = digits === '' ? 0 : Number.parseInt(digits, 10)
        if (Number.isNaN(next)) next = 0
        if (max != null) next = Math.min(max, next)
        onChange(next)
      }}
      className={className}
      {...props}
    />
  )
}

// type="date" placeholder gösteremediği için: değer yokken metin kutusu gibi görünür
// (placeholder = alan adı), odaklanınca tarih seçiciye döner.
function DateField({ value, onChange, placeholder }) {
  const [active, setActive] = useState(false)
  return (
    <input
      type={active || value ? 'date' : 'text'}
      value={value || ''}
      placeholder={placeholder}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      onChange={(event) => onChange(event.target.value)}
      className={cn(FIELD_CLASS, 'p-2.5 text-sm', !value && 'text-panel-text-muted')}
    />
  )
}

// Sınav genelindeki "4/22" biçimindeki sıra: kaçıncı + kaç kişi içinde, iki ayrı sayı kutusu.
function RankPairField({ label, rank, total, onRankChange, onTotalChange }) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-panel-text-muted">{label}</span>
      <div className="flex items-center gap-1">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={rank}
          placeholder="Sıra"
          onChange={(event) => onRankChange(event.target.value.replace(/[^0-9]/g, ''))}
          className={cn(FIELD_CLASS, 'p-1.5 text-center text-xs tabular-nums')}
        />
        <span className="text-xs text-panel-text-muted">/</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={total}
          placeholder="Toplam"
          onChange={(event) => onTotalChange(event.target.value.replace(/[^0-9]/g, ''))}
          className={cn(FIELD_CLASS, 'p-1.5 text-center text-xs tabular-nums')}
        />
      </div>
    </label>
  )
}

// Puan/sıra/ortalama girişi: serbest metin olarak tutulur (yazarken virgülü noktaya çevirir),
// sayıya çevirme yalnızca gönderim anında yapılır — yazarken "86." gibi ara durumlar bozulmaz.
function DetailField({ label, value, onChange }) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-panel-text-muted">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value.replace(',', '.').replace(/[^0-9.]/g, ''))}
        className={cn(FIELD_CLASS, 'p-1.5 text-center text-xs tabular-nums')}
      />
    </label>
  )
}

/* ------------------------------------------------------------------ D/Y/B satırı */

const NUM_CLASS = cn(
  FIELD_CLASS,
  'w-full p-2 text-center text-sm tabular-nums placeholder:font-medium placeholder:text-xs',
)

// Doğru / yanlış / boş — tek satırda, etiketsiz (alan adları input içinde soluk placeholder).
// total null ise (Etüt) toplam = D+Y+B; sabit toplam yoktur.
function CountsRow({ total, counts, name, onCount, readOnly = false }) {
  const sum = counts.correct + counts.wrong + counts.blank
  const fixed = total != null
  const matched = fixed ? sum === total : sum >= 1
  return (
    <div className="flex flex-wrap items-center gap-2">
      {name ? (
        <span className="min-w-[6.5rem] flex-1 truncate text-sm font-semibold text-panel-text">{name}</span>
      ) : null}
      <div className="grid flex-1 grid-cols-3 gap-2">
        <NumberField
          value={counts.correct}
          max={total ?? undefined}
          placeholder="Doğru"
          disabled={readOnly}
          onChange={(next) => onCount('correct', next)}
          className={cn(NUM_CLASS, 'placeholder:text-panel-green/60', readOnly && 'opacity-70')}
        />
        <NumberField
          value={counts.wrong}
          max={total ?? undefined}
          placeholder="Yanlış"
          disabled={readOnly}
          onChange={(next) => onCount('wrong', next)}
          className={cn(NUM_CLASS, 'placeholder:text-panel-red/60', readOnly && 'opacity-70')}
        />
        <NumberField
          value={counts.blank}
          max={total ?? undefined}
          placeholder="Boş"
          disabled={readOnly}
          onChange={(next) => onCount('blank', next)}
          className={cn(NUM_CLASS, 'placeholder:text-panel-text-muted/70', readOnly && 'opacity-70')}
        />
      </div>
      <span
        className={cn(
          'shrink-0 rounded-lg px-2 py-1.5 text-xs font-semibold tabular-nums',
          matched ? 'bg-panel-green-soft text-panel-green' : 'bg-panel-accent-soft text-panel-warm',
        )}
      >
        {fixed ? `${sum}/${total}` : `${sum} soru`}
      </span>
    </div>
  )
}

/* ------------------------------------------------------------------ soru bazlı giriş */

const QUESTION_STATUS_META = {
  dogru: { label: 'D', tone: 'bg-panel-green-soft text-panel-green', activeTone: 'bg-panel-green text-white' },
  yanlis: { label: 'Y', tone: 'bg-panel-red-soft text-panel-red', activeTone: 'bg-panel-red text-white' },
  bos: { label: 'B', tone: 'bg-panel-surface-soft text-panel-text-muted', activeTone: 'bg-panel-text-muted text-white' },
}

function defaultQuestionRow(orderNo) {
  return { orderNo, status: 'bos', topicName: '' }
}

function QuestionStatusToggle({ value, onChange }) {
  return (
    <div className="flex shrink-0 gap-1">
      {Object.entries(QUESTION_STATUS_META).map(([key, meta]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            'flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold transition-colors',
            value === key ? meta.activeTone : meta.tone,
          )}
        >
          {meta.label}
        </button>
      ))}
    </div>
  )
}

// Soru bazlı giriş: her soru için durum (D/Y/B) + konu adı. editableTotal true ise (Etüt)
// soru sayısı sonradan +/- ile değiştirilebilir; sabit toplamlı türlerde (Genel/Branş) satır
// sayısı total'a kilitlidir.
function QuestionRows({ idPrefix, questions, editableTotal, suggestions, onPatch, onAdd, onRemove }) {
  return (
    <div className="flex flex-col gap-1.5">
      <datalist id={idPrefix}>
        {suggestions.map((topic) => (
          <option key={topic} value={topic} />
        ))}
      </datalist>
      {questions.map((q, qi) => (
        <div key={qi} className="flex items-center gap-1.5">
          <span className="w-6 shrink-0 text-right text-xs font-semibold tabular-nums text-panel-text-muted">
            {q.orderNo}
          </span>
          <QuestionStatusToggle value={q.status} onChange={(status) => onPatch(qi, { status })} />
          <input
            type="text"
            list={idPrefix}
            value={q.topicName}
            onChange={(event) => onPatch(qi, { topicName: event.target.value })}
            placeholder="Konu (isteğe bağlı)"
            maxLength={200}
            className="h-8 min-w-0 flex-1 rounded-lg border border-panel-border bg-white px-2 text-xs text-panel-text placeholder:text-panel-text-muted/70"
          />
        </div>
      ))}
      {editableTotal ? (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onAdd}
            className="rounded-lg border border-dashed border-panel-blue/50 px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
          >
            + Soru ekle
          </button>
          {questions.length > 1 ? (
            <button
              type="button"
              onClick={onRemove}
              className="rounded-lg border border-dashed border-panel-red/40 px-2 py-1 text-xs font-semibold text-panel-red hover:bg-panel-red-soft"
            >
              Son soruyu sil
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ konu grubu karşılaştırması */

function emptyTopicComparisonRow() {
  return { topicName: '', score: '', classAvgScore: '', schoolAvgScore: '', turkeyAvgScore: '' }
}

// Konu grubu bazında karşılaştırma: sınav kurumu raporundaki (ör. "Sözcük Grubunda Anlam")
// öğrenci puanı + sınıf/okul/Türkiye ortalaması — ders geneli "Detay"inden bağımsız, tamamen
// isteğe bağlı, dinamik satır listesi (QuestionRows'un "+ Soru ekle" deseniyle aynı).
function TopicComparisonRows({ idPrefix, rows, suggestions, onPatch, onAdd, onRemove }) {
  return (
    <div className="flex flex-col gap-2">
      <datalist id={idPrefix}>
        {suggestions.map((topic) => (
          <option key={topic} value={topic} />
        ))}
      </datalist>
      {rows.map((row, ri) => (
        <div key={ri} className="flex flex-col gap-1.5 rounded-lg bg-panel-surface-soft/60 p-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              list={idPrefix}
              value={row.topicName}
              onChange={(event) => onPatch(ri, { topicName: event.target.value })}
              placeholder="Konu grubu adı"
              maxLength={200}
              className="h-8 min-w-0 flex-1 rounded-lg border border-panel-border bg-white px-2 text-xs text-panel-text placeholder:text-panel-text-muted/70"
            />
            <button
              type="button"
              aria-label="Konu grubunu sil"
              onClick={() => onRemove(ri)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-panel-text-muted hover:bg-panel-red-soft hover:text-panel-red"
            >
              <X size={14} />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <DetailField label="Puan" value={row.score} onChange={(v) => onPatch(ri, { score: v })} />
            <DetailField
              label="Sınıf Ort."
              value={row.classAvgScore}
              onChange={(v) => onPatch(ri, { classAvgScore: v })}
            />
            <DetailField
              label="Okul Ort."
              value={row.schoolAvgScore}
              onChange={(v) => onPatch(ri, { schoolAvgScore: v })}
            />
            <DetailField
              label="Türkiye Ort."
              value={row.turkeyAvgScore}
              onChange={(v) => onPatch(ri, { turkeyAvgScore: v })}
            />
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={onAdd}
        className="self-start rounded-lg border border-dashed border-panel-blue/50 px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
      >
        + Konu grubu ekle
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ Yeni / düzenle çekmecesi */

const emptyCounts = { correct: 0, wrong: 0, blank: 0 }

// Puan/sıra/ortalama alanları isteğe bağlıdır — boş string girilmemiş demektir.
const emptyDetail = {
  score: '',
  branchRank: '',
  schoolRank: '',
  overallRank: '',
  classAvgScore: '',
  schoolAvgScore: '',
  turkeyAvgScore: '',
}

function detailFromSubject(s) {
  const asText = (n) => (n == null ? '' : String(n))
  return {
    score: asText(s.score),
    branchRank: asText(s.branchRank),
    schoolRank: asText(s.schoolRank),
    overallRank: asText(s.overallRank),
    classAvgScore: asText(s.classAvgScore),
    schoolAvgScore: asText(s.schoolAvgScore),
    turkeyAvgScore: asText(s.turkeyAvgScore),
  }
}

function topicComparisonsFromSubject(s) {
  const asText = (n) => (n == null ? '' : String(n))
  return (s.topicComparisons || []).map((tc) => ({
    topicName: tc.topicName || '',
    score: asText(tc.score),
    classAvgScore: asText(tc.classAvgScore),
    schoolAvgScore: asText(tc.schoolAvgScore),
    turkeyAvgScore: asText(tc.turkeyAvgScore),
  }))
}

function buildInitialSubjects(kind, existing) {
  if (existing) {
    return existing.subjects.map((s) => {
      const hasQuestionRows = Array.isArray(s.questions) && s.questions.some((q) => q.status)
      return {
        subjectId: s.subjectId,
        subjectName: s.subjectName,
        // Etüt'te sabit toplam yok — D/Y/B'den türer.
        total: existing.kind === 'etut' ? null : s.totalQuestions,
        counts: { correct: s.correct, wrong: s.wrong, blank: s.blank },
        photos: [],
        questionsMode: hasQuestionRows,
        questions: hasQuestionRows
          ? [...s.questions]
              .sort((a, b) => a.orderNo - b.orderNo)
              .map((q) => ({ orderNo: q.orderNo, status: q.status, topicName: q.topicName || '' }))
          : [],
        detail: detailFromSubject(s),
        topicComparisons: topicComparisonsFromSubject(s),
      }
    })
  }
  if (kind === 'genel') {
    return GENEL_DENEME_TEMPLATE.map((tpl) => ({
      subjectId: undefined,
      subjectName: tpl.name,
      total: tpl.total,
      counts: { ...emptyCounts, blank: tpl.total },
      photos: [],
      questionsMode: false,
      questions: [],
      detail: { ...emptyDetail },
      topicComparisons: [],
    }))
  }
  // Etüt: sabit toplam yok (total null) — D/Y/B'yi kullanıcı girer.
  return [
    {
      subjectId: undefined,
      subjectName: '',
      total: kind === 'brans' ? BRANS_QUESTION_COUNT : null,
      counts: kind === 'brans' ? { ...emptyCounts, blank: BRANS_QUESTION_COUNT } : { ...emptyCounts },
      photos: [],
      questionsMode: false,
      questions: [],
      detail: { ...emptyDetail },
      topicComparisons: [],
    },
  ]
}

function ExamDrawer({ existing, initialKind, studentId, fetchTopicSuggestions, onClose, onSubmit, submitting }) {
  const [step, setStep] = useState(existing || initialKind ? 'form' : 'kind')
  const [kind, setKind] = useState(existing?.kind || initialKind || 'brans')
  const [examDate, setExamDate] = useState(existing?.examDate || todayISODate())
  const [title, setTitle] = useState(existing?.title || '')
  const [subjectRows, setSubjectRows] = useState(() =>
    buildInitialSubjects(existing?.kind || initialKind || 'brans', existing),
  )
  const [subjects, setSubjects] = useState([])
  const [error, setError] = useState('')
  const [captureFor, setCaptureFor] = useState(null) // index of subjectRows
  const [topicSuggestions, setTopicSuggestions] = useState({}) // subjectName -> string[]
  const [classLabel, setClassLabel] = useState(existing?.classLabel || '')
  const [schoolLabel, setSchoolLabel] = useState(existing?.schoolLabel || '')
  // Sınav genelindeki (ders bazlı değil) "4/22" biçimindeki şube/okul/Türkiye sırası — yalnızca
  // Genel Deneme'de anlamlı, sınav kurumu raporunun üst özet satırından elle girilir.
  const [overallRanks, setOverallRanks] = useState(() => ({
    branchRank: existing?.overallBranchRank != null ? String(existing.overallBranchRank) : '',
    branchRankTotal: existing?.overallBranchRankTotal != null ? String(existing.overallBranchRankTotal) : '',
    schoolRank: existing?.overallSchoolRank != null ? String(existing.overallSchoolRank) : '',
    schoolRankTotal: existing?.overallSchoolRankTotal != null ? String(existing.overallSchoolRankTotal) : '',
    turkeyRank: existing?.overallTurkeyRank != null ? String(existing.overallTurkeyRank) : '',
    turkeyRankTotal: existing?.overallTurkeyRankTotal != null ? String(existing.overallTurkeyRankTotal) : '',
  }))
  const patchOverallRank = (key, value) => setOverallRanks((prev) => ({ ...prev, [key]: value }))
  // Puan/sıra/ortalama: sınav kurumu raporundan (PDF/portal) elle girilen isteğe bağlı detay —
  // düzenlemede bu alanlardan biri doluysa varsayılan olarak açık gelir.
  const [showDetail, setShowDetail] = useState(
    () =>
      Boolean(existing?.classLabel) ||
      Boolean(existing?.schoolLabel) ||
      Boolean(existing?.overallBranchRank) ||
      Boolean(existing?.overallSchoolRank) ||
      Boolean(existing?.overallTurkeyRank) ||
      Boolean(existing?.subjects?.some((s) => s.score != null)),
  )
  // Konu grubu karşılaştırması: ders geneli Detay'dan bağımsız isteğe bağlı bölüm —
  // düzenlemede herhangi bir dersin konu grubu satırı varsa varsayılan olarak açık gelir.
  const [showTopicComparisons, setShowTopicComparisons] = useState(() =>
    Boolean(existing?.subjects?.some((s) => (s.topicComparisons || []).length > 0)),
  )

  useEffect(() => {
    cachedGet('/api/panel/subjects')
      .then((data) => setSubjects(data.subjects || []))
      .catch(() => setSubjects([]))
  }, [])

  const kindMeta = MOCK_EXAM_KINDS.find((k) => k.value === kind)
  const selectableSubjects = useMemo(() => gradeEightSubjects(subjects), [subjects])

  const chooseKind = (nextKind) => {
    setKind(nextKind)
    setSubjectRows(buildInitialSubjects(nextKind, null))
    setError('')
    setStep('form')
  }

  const patchRow = (index, patch) => {
    setSubjectRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  const patchDetail = (index, key, value) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => (i === index ? { ...row, detail: { ...row.detail, [key]: value } } : row)),
    )
  }

  const patchTopicComparison = (index, tcIndex, patch) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row
        return {
          ...row,
          topicComparisons: row.topicComparisons.map((tc, ti) => (ti === tcIndex ? { ...tc, ...patch } : tc)),
        }
      }),
    )
  }

  const addTopicComparisonRow = (index) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => (i === index ? { ...row, topicComparisons: [...row.topicComparisons, emptyTopicComparisonRow()] } : row)),
    )
    const subjectName = subjectRows[index]?.subjectName
    if (subjectName) loadTopicSuggestions(subjectName)
  }

  const removeTopicComparisonRow = (index, tcIndex) => {
    setSubjectRows((rows) =>
      rows.map((row, i) =>
        i === index ? { ...row, topicComparisons: row.topicComparisons.filter((_, ti) => ti !== tcIndex) } : row,
      ),
    )
  }

  const chooseSubject = (index, subjectId) => {
    const hit = subjects.find((s) => s.id === subjectId)
    patchRow(index, { subjectId, subjectName: hit?.name || '' })
  }

  const loadTopicSuggestions = useCallback(
    (subjectName) => {
      if (!fetchTopicSuggestions || !subjectName || topicSuggestions[subjectName]) return
      setTopicSuggestions((prev) => ({ ...prev, [subjectName]: [] }))
      fetchTopicSuggestions(subjectName, studentId)
        .then((topics) => setTopicSuggestions((prev) => ({ ...prev, [subjectName]: topics || [] })))
        .catch(() => {})
    },
    [fetchTopicSuggestions, studentId, topicSuggestions],
  )

  const setQuestionsMode = (index, enabled) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row
        if (!enabled) return { ...row, questionsMode: false }
        const total = row.total ?? row.counts.correct + row.counts.wrong + row.counts.blank
        const size = Math.max(1, total || 1)
        const questions =
          row.questions.length === size
            ? row.questions
            : Array.from({ length: size }, (_, qi) => row.questions[qi] || defaultQuestionRow(qi + 1))
        return { ...row, questionsMode: true, questions }
      }),
    )
    const subjectName = subjectRows[index]?.subjectName
    if (enabled && subjectName) loadTopicSuggestions(subjectName)
  }

  const patchQuestion = (index, qIndex, patch) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row
        return { ...row, questions: row.questions.map((q, qi) => (qi === qIndex ? { ...q, ...patch } : q)) }
      }),
    )
  }

  const addQuestionRow = (index) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => {
        if (i !== index || row.questions.length >= MAX_ETUT_QUESTIONS) return row
        return { ...row, questions: [...row.questions, defaultQuestionRow(row.questions.length + 1)] }
      }),
    )
  }

  const removeQuestionRow = (index) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => (i !== index || row.questions.length <= 1 ? row : { ...row, questions: row.questions.slice(0, -1) })),
    )
  }

  const setCount = (index, key, next) => {
    setSubjectRows((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row
        const fixed = row.total != null
        const counts = { ...row.counts, [key]: fixed ? Math.min(row.total, next) : next }
        // Sabit toplamlı türlerde (Branş/Genel) doğru/yanlış girildikçe boş otomatik hesaplanır.
        if (fixed && key !== 'blank') counts.blank = Math.max(0, row.total - counts.correct - counts.wrong)
        return { ...row, counts }
      }),
    )
  }

  const handleSubmit = () => {
    setError('')
    if (kindMeta?.dateRequired && !examDate) {
      setError('Sınav tarihi zorunludur.')
      return
    }
    for (const row of subjectRows) {
      if (!row.subjectName) {
        setError('Ders seçilmelidir.')
        return
      }
      if (row.questionsMode) {
        if (!row.questions.length) {
          setError(`${row.subjectName}: en az 1 soru olmalı.`)
          return
        }
        continue
      }
      const sum = row.counts.correct + row.counts.wrong + row.counts.blank
      if (row.total != null && sum !== row.total) {
        setError(`${row.subjectName || 'Ders'}: doğru + yanlış + boş toplamı ${row.total} olmalı.`)
        return
      }
      if (row.total == null && (sum < 1 || sum > MAX_ETUT_QUESTIONS)) {
        setError(`${row.subjectName || 'Ders'}: doğru + yanlış + boş toplamı 1 ile ${MAX_ETUT_QUESTIONS} arasında olmalı.`)
        return
      }
      if (row.photos.length > row.counts.wrong + row.counts.blank) {
        setError(`${row.subjectName}: fotoğraf sayısı yanlış + boş sayısını aşamaz.`)
        return
      }
    }

    const detailFields = (row) =>
      showDetail
        ? {
            score: toNumOrUndef(row.detail.score),
            branchRank: toNumOrUndef(row.detail.branchRank),
            schoolRank: toNumOrUndef(row.detail.schoolRank),
            overallRank: toNumOrUndef(row.detail.overallRank),
            classAvgScore: toNumOrUndef(row.detail.classAvgScore),
            schoolAvgScore: toNumOrUndef(row.detail.schoolAvgScore),
            turkeyAvgScore: toNumOrUndef(row.detail.turkeyAvgScore),
          }
        : {}

    const topicComparisonFields = (row) =>
      showTopicComparisons
        ? {
            topicComparisons: row.topicComparisons
              .filter((tc) => tc.topicName.trim())
              .map((tc) => ({
                topicName: tc.topicName.trim(),
                score: toNumOrUndef(tc.score),
                classAvgScore: toNumOrUndef(tc.classAvgScore),
                schoolAvgScore: toNumOrUndef(tc.schoolAvgScore),
                turkeyAvgScore: toNumOrUndef(tc.turkeyAvgScore),
              })),
          }
        : {}

    const payload = {
      kind,
      examDate: kind === 'etut' && !examDate ? null : examDate,
      title: title.trim() || undefined,
      classLabel: showDetail ? classLabel.trim() || undefined : undefined,
      schoolLabel: showDetail ? schoolLabel.trim() || undefined : undefined,
      overallBranchRank: showDetail && kind === 'genel' ? toNumOrUndef(overallRanks.branchRank) : undefined,
      overallBranchRankTotal: showDetail && kind === 'genel' ? toNumOrUndef(overallRanks.branchRankTotal) : undefined,
      overallSchoolRank: showDetail && kind === 'genel' ? toNumOrUndef(overallRanks.schoolRank) : undefined,
      overallSchoolRankTotal: showDetail && kind === 'genel' ? toNumOrUndef(overallRanks.schoolRankTotal) : undefined,
      overallTurkeyRank: showDetail && kind === 'genel' ? toNumOrUndef(overallRanks.turkeyRank) : undefined,
      overallTurkeyRankTotal: showDetail && kind === 'genel' ? toNumOrUndef(overallRanks.turkeyRankTotal) : undefined,
      subjects: subjectRows.map((row) => {
        const subjectId = row.subjectId || matchSubjectId(subjects, row.subjectName)
        if (row.questionsMode) {
          return {
            subjectId,
            subjectName: row.subjectName,
            totalQuestions: row.questions.length,
            questions: row.questions.map((q) => ({
              orderNo: q.orderNo,
              status: q.status,
              topicName: q.topicName?.trim() || undefined,
            })),
            ...detailFields(row),
            ...topicComparisonFields(row),
          }
        }
        return {
          subjectId,
          subjectName: row.subjectName,
          totalQuestions: row.total ?? row.counts.correct + row.counts.wrong + row.counts.blank,
          correct: row.counts.correct,
          wrong: row.counts.wrong,
          blank: row.counts.blank,
          photos: row.photos,
          ...detailFields(row),
          ...topicComparisonFields(row),
        }
      }),
    }
    onSubmit(payload)
  }

  const totalPhotos = subjectRows.reduce((sum, row) => sum + (row.questionsMode ? 0 : row.photos.length), 0)
  const encouragedPhotos = subjectRows.reduce(
    (sum, row) => sum + (row.questionsMode ? 0 : row.counts.wrong + row.counts.blank),
    0,
  )
  const anyQuestionsMode = subjectRows.some((row) => row.questionsMode)
  const KindIcon = KIND_ICONS[kind] || FileCheck2

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div
        className={cn(
          'flex max-h-[92vh] w-full min-w-0 flex-col overflow-hidden rounded-t-3xl bg-panel-surface shadow-2xl sm:max-h-[90vh] sm:rounded-2xl',
          kind === 'genel' ? 'sm:max-w-2xl' : 'sm:max-w-xl',
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-panel-border px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 className="truncate text-xl font-semibold text-panel-text">
              {existing ? 'Denemeyi Düzenle' : 'Yeni Deneme Ekle'}
            </h2>
            <p className="mt-1 text-sm font-medium text-panel-text-muted">
              {step === 'kind' ? 'Deneme türünü seç' : mockExamKindLabel(kind)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Kapat"
            onClick={onClose}
            disabled={submitting}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-panel-text-muted transition-colors hover:bg-panel-surface-soft hover:text-panel-text disabled:opacity-60"
          >
            <X size={20} />
          </button>
        </div>

        <div className="min-h-[22rem] flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
          {step === 'kind' ? (
            <div className="flex flex-col gap-2.5">
              {MOCK_EXAM_KINDS.map((option) => {
                const Icon = KIND_ICONS[option.value] || FileCheck2
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => chooseKind(option.value)}
                    className="flex items-start gap-3 rounded-xl border border-panel-border bg-white p-3.5 text-left shadow-sm transition-colors hover:border-panel-warm hover:bg-panel-warm-soft/35"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-panel-blue-soft text-panel-blue">
                      <Icon size={20} aria-hidden="true" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-panel-text">{option.label}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-panel-text-muted">{option.description}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 rounded-xl bg-panel-surface-soft/70 px-3 py-2">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-panel-text">
                  <KindIcon size={16} className="text-panel-blue" aria-hidden="true" />
                  {mockExamKindLabel(kind)}
                </span>
                {!existing ? (
                  <button
                    type="button"
                    onClick={() => setStep('kind')}
                    className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
                  >
                    Türü değiştir
                  </button>
                ) : null}
              </div>

              <div className="flex flex-col gap-2.5">
                <DateField
                  value={examDate}
                  onChange={setExamDate}
                  placeholder={`Sınav tarihi${kindMeta?.dateRequired ? '' : ' (isteğe bağlı)'}`}
                />
                <input
                  type="text"
                  value={title}
                  maxLength={200}
                  placeholder="Başlık (isteğe bağlı)"
                  onChange={(event) => setTitle(event.target.value)}
                  className={cn(FIELD_CLASS, 'p-2.5 text-sm')}
                />
                {kind !== 'genel' ? (
                  <select
                    aria-label="Ders"
                    value={subjectRows[0]?.subjectId || ''}
                    onChange={(event) => chooseSubject(0, event.target.value)}
                    className={cn(FIELD_CLASS, 'p-2.5 text-sm', !subjectRows[0]?.subjectId && 'text-panel-text-muted')}
                  >
                    <option value="">Ders seçin</option>
                    {selectableSubjects.map((subject) => (
                      <option key={subject.id} value={subject.id}>
                        {subject.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDetail((v) => !v)}
                    className="self-start rounded-lg px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
                  >
                    {showDetail ? 'Puan / sıra detayını gizle' : '+ Puan / sıra detayı ekle (isteğe bağlı)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTopicComparisons((v) => !v)}
                    className="self-start rounded-lg px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
                  >
                    {showTopicComparisons
                      ? 'Konu grubu karşılaştırmasını gizle'
                      : '+ Konu grubu karşılaştırması ekle (isteğe bağlı)'}
                  </button>
                </div>
                {showDetail ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={classLabel}
                      maxLength={50}
                      placeholder="Sınıf (ör. 8D, isteğe bağlı)"
                      onChange={(event) => setClassLabel(event.target.value)}
                      className={cn(FIELD_CLASS, 'p-2.5 text-sm')}
                    />
                    <input
                      type="text"
                      value={schoolLabel}
                      maxLength={200}
                      placeholder="Okul adı (isteğe bağlı)"
                      onChange={(event) => setSchoolLabel(event.target.value)}
                      className={cn(FIELD_CLASS, 'p-2.5 text-sm')}
                    />
                  </div>
                ) : null}
                {showDetail && kind === 'genel' ? (
                  <div className="grid grid-cols-3 gap-2 rounded-lg bg-panel-surface-soft/60 p-2">
                    <RankPairField
                      label="Genel Şube Sıra"
                      rank={overallRanks.branchRank}
                      total={overallRanks.branchRankTotal}
                      onRankChange={(v) => patchOverallRank('branchRank', v)}
                      onTotalChange={(v) => patchOverallRank('branchRankTotal', v)}
                    />
                    <RankPairField
                      label="Genel Okul Sıra"
                      rank={overallRanks.schoolRank}
                      total={overallRanks.schoolRankTotal}
                      onRankChange={(v) => patchOverallRank('schoolRank', v)}
                      onTotalChange={(v) => patchOverallRank('schoolRankTotal', v)}
                    />
                    <RankPairField
                      label="Genel Türkiye Sıra"
                      rank={overallRanks.turkeyRank}
                      total={overallRanks.turkeyRankTotal}
                      onRankChange={(v) => patchOverallRank('turkeyRank', v)}
                      onTotalChange={(v) => patchOverallRank('turkeyRankTotal', v)}
                    />
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-2.5">
                {kind === 'genel' ? (
                  <p className="text-xs font-medium text-panel-text-muted">Her ders için doğru / yanlış / boş sayısı</p>
                ) : kind === 'etut' ? (
                  <p className="text-xs font-medium text-panel-text-muted">
                    Doğru / yanlış / boş — toplam soru sayısı bunların toplamıdır
                  </p>
                ) : null}
                {subjectRows.map((row, index) => {
                  const questionCounts = row.questionsMode
                    ? {
                        correct: row.questions.filter((q) => q.status === 'dogru').length,
                        wrong: row.questions.filter((q) => q.status === 'yanlis').length,
                        blank: row.questions.filter((q) => q.status === 'bos').length,
                      }
                    : row.counts
                  return (
                    <div key={index} className="flex flex-col gap-2 rounded-xl border border-panel-border bg-white p-3">
                      <div className="flex items-center justify-between gap-2">
                        {kind === 'genel' ? <span className="flex-1" /> : null}
                        <button
                          type="button"
                          onClick={() => setQuestionsMode(index, !row.questionsMode)}
                          className={cn(
                            'shrink-0 rounded-lg px-2 py-1 text-xs font-semibold transition-colors',
                            row.questionsMode
                              ? 'bg-panel-blue-soft text-panel-blue'
                              : 'text-panel-blue hover:bg-panel-blue-soft',
                          )}
                        >
                          {row.questionsMode ? 'Basit moda dön' : 'Soru bazlı gir'}
                        </button>
                      </div>

                      <CountsRow
                        total={row.total}
                        counts={questionCounts}
                        name={kind === 'genel' ? row.subjectName : null}
                        readOnly={row.questionsMode}
                        onCount={(key, next) => setCount(index, key, next)}
                      />

                      {showDetail ? (
                        <div className="grid grid-cols-2 gap-2 rounded-lg bg-panel-surface-soft/60 p-2 sm:grid-cols-4">
                          <DetailField
                            label="Puan"
                            value={row.detail.score}
                            onChange={(v) => patchDetail(index, 'score', v)}
                          />
                          <DetailField
                            label="Şube Sıra"
                            value={row.detail.branchRank}
                            onChange={(v) => patchDetail(index, 'branchRank', v)}
                          />
                          <DetailField
                            label="Okul Sıra"
                            value={row.detail.schoolRank}
                            onChange={(v) => patchDetail(index, 'schoolRank', v)}
                          />
                          <DetailField
                            label="Genel Sıra"
                            value={row.detail.overallRank}
                            onChange={(v) => patchDetail(index, 'overallRank', v)}
                          />
                          <DetailField
                            label="Sınıf Ort."
                            value={row.detail.classAvgScore}
                            onChange={(v) => patchDetail(index, 'classAvgScore', v)}
                          />
                          <DetailField
                            label="Okul Ort."
                            value={row.detail.schoolAvgScore}
                            onChange={(v) => patchDetail(index, 'schoolAvgScore', v)}
                          />
                          <DetailField
                            label="Türkiye Ort."
                            value={row.detail.turkeyAvgScore}
                            onChange={(v) => patchDetail(index, 'turkeyAvgScore', v)}
                          />
                        </div>
                      ) : null}

                      {showTopicComparisons ? (
                        <TopicComparisonRows
                          idPrefix={`mock-exam-topic-comparisons-${index}`}
                          rows={row.topicComparisons}
                          suggestions={topicSuggestions[row.subjectName] || []}
                          onPatch={(ti, patch) => patchTopicComparison(index, ti, patch)}
                          onAdd={() => addTopicComparisonRow(index)}
                          onRemove={(ti) => removeTopicComparisonRow(index, ti)}
                        />
                      ) : null}

                      {row.questionsMode ? (
                        <QuestionRows
                          idPrefix={`mock-exam-topics-${index}`}
                          questions={row.questions}
                          editableTotal={row.total == null}
                          suggestions={topicSuggestions[row.subjectName] || []}
                          onPatch={(qi, patch) => patchQuestion(index, qi, patch)}
                          onAdd={() => addQuestionRow(index)}
                          onRemove={() => removeQuestionRow(index)}
                        />
                      ) : !existing ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {row.photos.map((photo, photoIndex) => (
                            <div
                              key={photoIndex}
                              className="relative h-14 w-14 overflow-hidden rounded-lg border border-panel-border"
                            >
                              <img src={photo} alt="" className="h-full w-full object-cover" />
                              <button
                                type="button"
                                onClick={() => patchRow(index, { photos: row.photos.filter((_, i) => i !== photoIndex) })}
                                className="absolute right-0 top-0 rounded-bl-lg bg-black/60 p-0.5 text-white transition-colors hover:bg-black/80"
                                aria-label="Görseli kaldır"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ))}
                          {row.photos.length < row.counts.wrong + row.counts.blank ? (
                            <button
                              type="button"
                              onClick={() => setCaptureFor(index)}
                              className="flex h-14 items-center gap-1.5 rounded-lg border border-dashed border-panel-blue/50 bg-panel-blue-soft/40 px-3 text-xs font-semibold text-panel-blue transition-colors hover:bg-panel-blue-soft"
                            >
                              <ImagePlus size={16} aria-hidden="true" />
                              Hata görseli ekle
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>

              {existing || anyQuestionsMode ? (
                <p className="rounded-xl bg-panel-surface-soft px-4 py-3 text-xs text-panel-text-muted">
                  Hata görselleri denemeyi kaydettikten sonra karttan eklenip çıkarılabilir.
                </p>
              ) : encouragedPhotos > 0 && totalPhotos < encouragedPhotos ? (
                <p className="rounded-xl bg-panel-yellow-soft px-4 py-3 text-sm text-panel-yellow">
                  {encouragedPhotos} yanlış/boş sorudan {totalPhotos} tanesinin görseli eklendi. Görseller Hata
                  Defteri&apos;nde &quot;Deneme Sınavları&quot; altında toplanır — eklemen önerilir.
                </p>
              ) : null}

              {error ? (
                <div className="rounded-xl bg-panel-accent-soft px-4 py-3 text-sm font-medium text-panel-warm">{error}</div>
              ) : null}
            </div>
          )}
        </div>

        {step === 'form' ? (
          <div className="flex flex-col gap-2 border-t border-panel-border px-4 py-3 sm:flex-row sm:justify-end sm:gap-3 sm:px-6 sm:py-4">
            <Button variant="secondary" size="md" onClick={onClose} disabled={submitting} className="h-11 sm:h-10">
              Vazgeç
            </Button>
            <Button size="md" onClick={handleSubmit} disabled={submitting} className="h-11 sm:h-10">
              {submitting ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : null}
              {existing ? 'Değişiklikleri Kaydet' : 'Denemeyi Ekle'}
            </Button>
          </div>
        ) : null}
      </div>

      {captureFor !== null ? (
        <MistakePhotoCaptureModal
          onClose={() => setCaptureFor(null)}
          onSave={async (dataUrl) => {
            patchRow(captureFor, { photos: [...subjectRows[captureFor].photos, dataUrl] })
          }}
        />
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ görsel görüntüleme */

function PhotoModal({ questions, fetchPhoto, onClose, onDelete }) {
  const [index, setIndex] = useState(0)
  const [urls, setUrls] = useState({})
  const item = questions[index]

  useEffect(() => {
    if (!item || urls[item.id] || !item.hasPhoto) return
    let ignore = false
    fetchPhoto(item.id)
      .then((url) => {
        if (!ignore) setUrls((prev) => ({ ...prev, [item.id]: url }))
      })
      .catch(() => {})
    return () => {
      ignore = true
    }
  }, [item, fetchPhoto, urls])

  if (!item) return null

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black/90 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <span className="text-sm font-semibold tabular-nums">
          {index + 1} / {questions.length}
        </span>
        <div className="flex items-center gap-2">
          {onDelete ? (
            <button
              type="button"
              onClick={() => onDelete(item.id)}
              className="flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-3 text-xs font-semibold transition-colors hover:bg-white/25"
            >
              <Trash2 size={14} aria-hidden="true" /> Sil
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 transition-colors hover:bg-white/25"
            aria-label="Kapat"
          >
            <X size={18} />
          </button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center px-4 pb-4">
        {urls[item.id] ? (
          <img src={urls[item.id]} alt="" className="max-h-full max-w-full rounded-xl object-contain" />
        ) : (
          <Loader2 size={28} className="animate-spin text-white/70" />
        )}
      </div>
      {questions.length > 1 ? (
        <div className="flex items-center justify-center gap-3 pb-5 text-white">
          <button
            type="button"
            onClick={() => setIndex((index - 1 + questions.length) % questions.length)}
            className="rounded-full bg-white/15 px-4 py-2 text-sm font-medium transition-colors hover:bg-white/25"
          >
            Önceki
          </button>
          <button
            type="button"
            onClick={() => setIndex((index + 1) % questions.length)}
            className="rounded-full bg-white/15 px-4 py-2 text-sm font-medium transition-colors hover:bg-white/25"
          >
            Sonraki
          </button>
        </div>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ deneme kartı */

// D/Y/B/Net/%/Puan/Şube/Okul/Genel sütunları sm+ genişlikte sabit kolonlu bir grid'e oturur —
// ders adı uzunluğu ne olursa olsun tüm satırlarda aynı hizada durur (bkz. mobilde eski
// flex-wrap davranışı korunur, dar ekranda 10 sabit sütun sığmaz). showComparisonColumns
// denemedeki HERHANGİ bir dersin puan/sıra verisi olup olmadığına göre (ExamCard'da hesaplanır)
// Puan/Şube/Okul/Genel sütunlarını tamamen gösterir/gizler — tek tek dersler eksikse "—" basılır,
// böylece bu veriyi hiç kullanmayan denemelerde (branş/etüt) sütunlar boşuna açılmaz.
const SUBJECT_ROW_GRID_COLS =
  'sm:grid-cols-[minmax(8rem,1fr)_2.75rem_2.75rem_2.75rem_4.25rem_3rem_4.5rem_4rem_4rem_4.75rem]'
const SUBJECT_ROW_GRID_COLS_COMPACT = 'sm:grid-cols-[minmax(8rem,1fr)_2.75rem_2.75rem_2.75rem_4.25rem_3rem]'

function SubjectLine({ subject, readOnly, showComparisonColumns, onViewPhotos, onAddPhoto, onManageQuestions }) {
  const isQuestionMode = Array.isArray(subject.questions) && subject.questions.some((q) => q.status)
  const hasActions =
    subject.photoCount > 0 ||
    (!readOnly && isQuestionMode && onManageQuestions) ||
    (!readOnly && !isQuestionMode && onAddPhoto)

  return (
    <div className="border-t border-panel-border/60 py-2.5 first:border-t-0">
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:grid sm:items-center sm:gap-y-0',
          showComparisonColumns ? SUBJECT_ROW_GRID_COLS : SUBJECT_ROW_GRID_COLS_COMPACT,
        )}
      >
        <span className="min-w-28 flex-1 text-sm font-semibold text-panel-text sm:min-w-0 sm:flex-none">
          {subject.subjectName}
        </span>
        <StatPill
          label="D"
          value={subject.correct}
          tone="bg-panel-green-soft text-panel-green"
          className="sm:justify-self-center"
        />
        <StatPill
          label="Y"
          value={subject.wrong}
          tone="bg-panel-red-soft text-panel-red"
          className="sm:justify-self-center"
        />
        <StatPill
          label="B"
          value={subject.blank}
          tone="bg-panel-surface-soft text-panel-text-muted"
          className="sm:justify-self-center"
        />
        <StatPill
          label="Net"
          value={subject.net}
          tone="bg-panel-blue-soft text-panel-blue"
          className="sm:justify-self-center"
        />
        <span
          className={cn(
            'rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums sm:justify-self-center',
            successTone(subject.successRate),
          )}
        >
          %{subject.successRate}
        </span>
        {showComparisonColumns ? (
          <>
            {subject.score != null ? (
              <StatPill
                label="Puan"
                value={subject.score}
                tone="bg-panel-lilac-soft text-panel-lilac"
                className="sm:justify-self-center"
              />
            ) : (
              <span className="text-xs text-panel-text-muted sm:justify-self-center">—</span>
            )}
            <span className="text-[11px] font-medium text-panel-text-muted sm:justify-self-center">
              {subject.branchRank != null ? `Şube ${subject.branchRank}` : '—'}
            </span>
            <span className="text-[11px] font-medium text-panel-text-muted sm:justify-self-center">
              {subject.schoolRank != null ? `Okul ${subject.schoolRank}` : '—'}
            </span>
            <span className="text-[11px] font-medium text-panel-text-muted sm:justify-self-center">
              {subject.overallRank != null ? `Genel ${subject.overallRank}` : '—'}
            </span>
          </>
        ) : null}
      </div>

      {hasActions ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {subject.photoCount > 0 ? (
            <button
              type="button"
              onClick={onViewPhotos}
              className="inline-flex items-center gap-1 rounded-lg bg-panel-blue-soft px-2 py-1 text-xs font-semibold text-panel-blue hover:brightness-95"
            >
              <ImagePlus size={13} aria-hidden="true" />
              {subject.photoCount} görsel
            </button>
          ) : null}
          {!readOnly && isQuestionMode && onManageQuestions ? (
            <button
              type="button"
              onClick={onManageQuestions}
              className="inline-flex items-center gap-1 rounded-lg border border-dashed border-panel-blue/50 px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
            >
              <ImagePlus size={13} aria-hidden="true" /> Soruları yönet
            </button>
          ) : !readOnly && !isQuestionMode && onAddPhoto ? (
            <button
              type="button"
              onClick={onAddPhoto}
              className="inline-flex items-center gap-1 rounded-lg border border-dashed border-panel-blue/50 px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
            >
              <Plus size={13} aria-hidden="true" /> Görsel ekle
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

// Soru bazlı bir dersin yanlış/boş sorularını listeler; her birine ayrı ayrı fotoğraf
// eklenebilir/görüntülenebilir (eski moddaki tek "Görsel ekle" sıralı akışının yerine).
function QuestionPhotoManagerModal({ subject, fetchPhoto, onAddPhoto, onDeletePhoto, onClose }) {
  const [captureFor, setCaptureFor] = useState(null) // questionRowId
  const [viewingId, setViewingId] = useState(null) // questionRowId
  const wrongOrBlank = (subject.questions || []).filter((q) => q.status === 'yanlis' || q.status === 'bos')
  const viewingQuestion = viewingId ? wrongOrBlank.find((q) => q.questionRowId === viewingId) : null

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-panel-surface shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-panel-border px-4 py-3">
          <h3 className="min-w-0 truncate text-sm font-semibold text-panel-text">
            {subject.subjectName} — yanlış/boş sorular
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="shrink-0 rounded-full p-1.5 text-panel-text-muted hover:bg-panel-surface-soft"
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-panel-border/60 px-4">
          {wrongOrBlank.length === 0 ? (
            <p className="py-6 text-center text-sm text-panel-text-muted">Bu derste yanlış/boş soru yok.</p>
          ) : (
            wrongOrBlank.map((q) => (
              <div key={q.questionRowId} className="flex items-center gap-2 py-2.5">
                <span className="w-6 shrink-0 text-right text-xs font-semibold tabular-nums text-panel-text-muted">
                  {q.orderNo}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold',
                    q.status === 'yanlis' ? 'bg-panel-red-soft text-panel-red' : 'bg-panel-surface-soft text-panel-text-muted',
                  )}
                >
                  {q.status === 'yanlis' ? 'Y' : 'B'}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-panel-text-muted">{q.topicName || 'Konu yok'}</span>
                {q.hasPhoto ? (
                  <button
                    type="button"
                    onClick={() => setViewingId(q.questionRowId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-panel-blue-soft px-2 py-1 text-xs font-semibold text-panel-blue hover:brightness-95"
                  >
                    Görüntüle
                  </button>
                ) : onAddPhoto ? (
                  <button
                    type="button"
                    onClick={() => setCaptureFor(q.questionRowId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-dashed border-panel-blue/50 px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
                  >
                    <ImagePlus size={13} aria-hidden="true" /> Ekle
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
      </div>

      {captureFor ? (
        <MistakePhotoCaptureModal
          onClose={() => setCaptureFor(null)}
          onSave={async (dataUrl) => {
            await onAddPhoto(captureFor, dataUrl)
          }}
        />
      ) : null}

      {viewingQuestion ? (
        <PhotoModal
          questions={[viewingQuestion]}
          fetchPhoto={fetchPhoto}
          onClose={() => setViewingId(null)}
          onDelete={
            onDeletePhoto
              ? async (wrongQuestionId) => {
                  await onDeletePhoto(wrongQuestionId)
                  setViewingId(null)
                }
              : undefined
          }
        />
      ) : null}
    </div>
  )
}

// Sabit sırada, CVD-güvenli 4 renk (bkz. dataviz kılavuzu referans paleti, slot 1-4):
// öğrenci / sınıf / okul / Türkiye ortalaması hep aynı renkte kalır.
const COMPARISON_COLORS = { student: '#2a78d6', classAvg: '#eb6834', schoolAvg: '#1baf7a', turkeyAvg: '#eda100' }

function shortenSubjectName(name) {
  return name.length > 14 ? `${name.slice(0, 13)}…` : name
}

function ComparisonChartTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const fullName = payload[0]?.payload?.fullName
  return (
    <div className="rounded-xl border border-panel-border bg-panel-surface px-3 py-2 text-xs shadow-lg">
      {fullName ? <p className="mb-1 font-bold text-panel-text">{fullName}</p> : null}
      {payload
        .filter((entry) => entry.value != null)
        .map((entry) => (
          <p key={entry.dataKey} className="flex items-center gap-2 text-panel-text-muted">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} />
            <span className="font-semibold text-panel-text">{entry.name}</span>
            <span className="ml-auto pl-3 font-bold tabular-nums text-panel-text">{entry.value}</span>
          </p>
        ))}
    </div>
  )
}

// Puan girilmiş dersleri; öğrenci/sınıf/okul/genel ortalaması karşılaştırma grafiği. Legend
// kasıtlı olarak jenerik ("Sınıf" / "Okul" / "Genel") — sınav kaydındaki gerçek sınıf/okul adı
// (classLabel/schoolLabel) burada gösterilmez, sadece formda ve ileride başka bir yerde
// kullanılmak üzere saklanır.
function ExamComparisonChart({ exam }) {
  const rows = (exam.subjects || [])
    .filter((s) => s.score != null)
    .map((s) => ({
      name: shortenSubjectName(s.subjectName),
      fullName: s.subjectName,
      student: s.score,
      classAvg: s.classAvgScore ?? undefined,
      schoolAvg: s.schoolAvgScore ?? undefined,
      turkeyAvg: s.turkeyAvgScore ?? undefined,
    }))
  if (rows.length === 0) return null

  const axisTick = { fontSize: 10, fill: 'var(--color-panel-text-muted)' }

  return (
    <div className="min-w-0 rounded-xl border border-panel-border bg-white p-3">
      <p className="mb-2 text-xs font-semibold text-panel-text-muted">Puan karşılaştırması</p>
      <div className="h-48 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%">
            <CartesianGrid vertical={false} stroke="var(--color-panel-border)" strokeDasharray="3 3" />
            <XAxis dataKey="name" tick={axisTick} axisLine={false} tickLine={false} interval={0} />
            <YAxis domain={[0, 100]} tick={axisTick} axisLine={false} tickLine={false} width={30} />
            <Tooltip cursor={{ fill: 'var(--color-panel-surface-soft)' }} content={<ComparisonChartTooltip />} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="student" name="Öğrenci" fill={COMPARISON_COLORS.student} radius={[4, 4, 0, 0]} />
            <Bar dataKey="classAvg" name="Sınıf" fill={COMPARISON_COLORS.classAvg} radius={[4, 4, 0, 0]} />
            <Bar dataKey="schoolAvg" name="Okul" fill={COMPARISON_COLORS.schoolAvg} radius={[4, 4, 0, 0]} />
            <Bar dataKey="turkeyAvg" name="Genel" fill={COMPARISON_COLORS.turkeyAvg} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

// Konu grubu bazında (ör. "Sözcük Grubunda Anlam") karşılaştırma — ExamComparisonChart ile
// aynı görsel dil, ama X ekseni ders değil konu grubu; denemedeki tüm derslerin konu grubu
// satırları tek grafikte birleştirilir (isteğe bağlı, veri yoksa hiç render edilmez).
function TopicComparisonChart({ exam }) {
  const rows = (exam.subjects || []).flatMap((s) =>
    (s.topicComparisons || [])
      .filter((tc) => tc.score != null)
      .map((tc) => ({
        name: shortenSubjectName(tc.topicName),
        fullName: tc.topicName,
        student: tc.score,
        classAvg: tc.classAvgScore ?? undefined,
        schoolAvg: tc.schoolAvgScore ?? undefined,
        turkeyAvg: tc.turkeyAvgScore ?? undefined,
      })),
  )
  if (rows.length === 0) return null

  const axisTick = { fontSize: 10, fill: 'var(--color-panel-text-muted)' }

  return (
    <div className="min-w-0 rounded-xl border border-panel-border bg-white p-3">
      <p className="mb-2 text-xs font-semibold text-panel-text-muted">Konu grubu karşılaştırması</p>
      <div className="h-48 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%">
            <CartesianGrid vertical={false} stroke="var(--color-panel-border)" strokeDasharray="3 3" />
            <XAxis dataKey="name" tick={axisTick} axisLine={false} tickLine={false} interval={0} />
            <YAxis domain={[0, 100]} tick={axisTick} axisLine={false} tickLine={false} width={30} />
            <Tooltip cursor={{ fill: 'var(--color-panel-surface-soft)' }} content={<ComparisonChartTooltip />} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="student" name="Öğrenci" fill={COMPARISON_COLORS.student} radius={[4, 4, 0, 0]} />
            <Bar dataKey="classAvg" name="Sınıf" fill={COMPARISON_COLORS.classAvg} radius={[4, 4, 0, 0]} />
            <Bar dataKey="schoolAvg" name="Okul" fill={COMPARISON_COLORS.schoolAvg} radius={[4, 4, 0, 0]} />
            <Bar dataKey="turkeyAvg" name="Genel" fill={COMPARISON_COLORS.turkeyAvg} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ Sınav Deneyimi Analizi */

// Deneme sonucunun yanında: sınav duygusu (tek seçim), deneyim etiketleri (çoklu seçim),
// "ne öğrendim" notu ve bir sonraki deneme hedefi. Mevcut sonuç formundan (ExamDrawer) tamamen
// bağımsız, kendi "Kaydet"i olan hafif bir alt-form — 1-2 dakikada doldurulacak şekilde sade
// tutulur (uzun form/psikolojik değerlendirme hissi vermemesi için puan/rozet/gamification yok).
function ExperienceReadOnlySummary({ exam }) {
  const meta = examMoodMeta(exam.experienceMood)
  if (!exam.experienceMood) {
    return (
      <p className="rounded-xl bg-panel-surface-soft px-3 py-2.5 text-xs text-panel-text-muted">
        Bu deneme için henüz sınav deneyimi değerlendirmesi yapılmadı.
      </p>
    )
  }
  return (
    <div className="rounded-xl border border-panel-border bg-white p-3">
      <p className="text-sm font-semibold text-panel-text">
        {meta ? `${meta.emoji} ${meta.label}` : exam.experienceMood}
      </p>
      {exam.experienceTags?.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {exam.experienceTags.map((tag) => (
            <span
              key={tag}
              className="rounded-lg bg-panel-surface-soft px-2 py-0.5 text-xs font-medium text-panel-text-muted"
            >
              {experienceTagLabel(tag)}
            </span>
          ))}
        </div>
      ) : null}
      {exam.experienceLearningNote ? (
        <p className="mt-2 text-sm leading-snug text-panel-text">
          <span className="font-semibold text-panel-text-muted">Öğrendiği: </span>
          {exam.experienceLearningNote}
        </p>
      ) : null}
      {exam.experienceNextAction ? (
        <p className="mt-1 text-sm leading-snug text-panel-text">
          <span className="font-semibold text-panel-text-muted">Sonraki hedefi: </span>
          {exam.experienceNextAction}
        </p>
      ) : null}
      {exam.experiencePreviousActionReview ? (
        <p className="mt-1.5 text-xs text-panel-text-muted">
          Önceki hedefini &ldquo;{previousActionReviewLabel(exam.experiencePreviousActionReview)}&rdquo; uyguladığını
          belirtti.
        </p>
      ) : null}
    </div>
  )
}

function ExperienceForm({ exam, studentId, updateExperience, onSaved, onCancel, showCancel }) {
  const [mood, setMood] = useState(exam.experienceMood || '')
  const [tags, setTags] = useState(exam.experienceTags || [])
  const [learningNote, setLearningNote] = useState(exam.experienceLearningNote || '')
  const [nextAction, setNextAction] = useState(exam.experienceNextAction || '')
  const [previousReview, setPreviousReview] = useState(exam.experiencePreviousActionReview || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const toggleTag = (value) => {
    setTags((prev) => (prev.includes(value) ? prev.filter((t) => t !== value) : [...prev, value]))
  }

  const handleSave = async () => {
    if (!mood) {
      setError('Sınav duygusunu seçmelisin.')
      return
    }
    setError('')
    setSaving(true)
    try {
      await updateExperience(
        exam.id,
        {
          mood,
          tags,
          learningNote: learningNote.trim() || undefined,
          nextAction: nextAction.trim() || undefined,
          previousActionReview: previousReview || undefined,
        },
        studentId,
      )
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const pendingGoal = exam.previousGoalReview?.status === 'pending' ? exam.previousGoalReview : null

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-panel-border bg-white p-3">
      <div>
        <p className="mb-1.5 text-xs font-semibold text-panel-text-muted">
          Sınav sırasında genel olarak nasıl hissettin?
        </p>
        <div className="flex flex-wrap gap-1.5">
          {EXAM_MOODS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={mood === option.value}
              onClick={() => setMood(option.value)}
              className={cn(
                'flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                mood === option.value
                  ? 'border-panel-blue bg-panel-blue-soft text-panel-blue'
                  : 'border-panel-border text-panel-text-muted hover:bg-panel-surface-soft',
              )}
            >
              <span aria-hidden="true">{option.emoji}</span> {option.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-1.5 text-xs font-semibold text-panel-text-muted">
          Bu denemede neler yaşadın? (birden fazla seçebilirsin, isteğe bağlı)
        </p>
        <div className="flex flex-wrap gap-1.5">
          {EXPERIENCE_TAGS.map((tag) => (
            <button
              key={tag.value}
              type="button"
              aria-pressed={tags.includes(tag.value)}
              onClick={() => toggleTag(tag.value)}
              className={cn(
                'rounded-lg border px-2 py-1 text-xs font-medium transition-colors',
                tags.includes(tag.value)
                  ? 'border-panel-blue bg-panel-blue-soft text-panel-blue'
                  : 'border-panel-border text-panel-text-muted hover:bg-panel-surface-soft',
              )}
            >
              {tag.label}
            </button>
          ))}
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-panel-text-muted">Bu sınavdan ne öğrendim? (isteğe bağlı)</span>
        <textarea
          value={learningNote}
          maxLength={MOCK_EXAM_EXPERIENCE_LEARNING_NOTE_MAX}
          onChange={(event) => setLearningNote(event.target.value)}
          placeholder="Matematikte uzun sorularda fazla zaman harcadım."
          rows={2}
          className={cn(FIELD_CLASS, 'resize-none p-2 text-sm')}
        />
        <span className="self-end text-[10px] text-panel-text-muted">
          {learningNote.length}/{MOCK_EXAM_EXPERIENCE_LEARNING_NOTE_MAX}
        </span>
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-panel-text-muted">
          Bir sonraki deneme için (isteğe bağlı)
        </span>
        <input
          type="text"
          value={nextAction}
          maxLength={MOCK_EXAM_EXPERIENCE_NEXT_ACTION_MAX}
          onChange={(event) => setNextAction(event.target.value)}
          placeholder="Son 10 dakikayı kontrole ayıracağım."
          className={cn(FIELD_CLASS, 'p-2 text-sm')}
        />
      </label>

      {pendingGoal ? (
        <div className="rounded-lg bg-panel-surface-soft p-2.5">
          <p className="text-xs font-medium text-panel-text-muted">Geçen denemede kendine şunu söylemiştin:</p>
          <p className="mt-0.5 text-sm font-medium text-panel-text">&ldquo;{pendingGoal.previousNextAction}&rdquo;</p>
          <p className="mt-1.5 text-xs font-semibold text-panel-text-muted">Bunu uygulayabildin mi?</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {PREVIOUS_ACTION_REVIEW_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={previousReview === option.value}
                onClick={() => setPreviousReview(option.value)}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors',
                  previousReview === option.value
                    ? 'border-panel-blue bg-panel-blue-soft text-panel-blue'
                    : 'border-panel-border text-panel-text-muted hover:bg-panel-surface-soft',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {error ? <p className="text-xs font-medium text-panel-red">{error}</p> : null}

      <div className="flex justify-end gap-2">
        {showCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-panel-text-muted hover:bg-panel-surface-soft disabled:opacity-60"
          >
            Vazgeç
          </button>
        ) : null}
        <Button size="sm" onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
          Kaydet
        </Button>
      </div>
    </div>
  )
}

function ExperienceSection({ exam, canEdit, updateExperience, studentId, onChanged }) {
  const [editing, setEditing] = useState(false)

  if (!canEdit) {
    return <ExperienceReadOnlySummary exam={exam} />
  }

  if (!exam.experienceMood || editing) {
    return (
      <ExperienceForm
        exam={exam}
        studentId={studentId}
        updateExperience={updateExperience}
        showCancel={Boolean(exam.experienceMood)}
        onCancel={() => setEditing(false)}
        onSaved={() => {
          setEditing(false)
          onChanged?.()
        }}
      />
    )
  }

  const meta = examMoodMeta(exam.experienceMood)
  return (
    <div className="rounded-xl border border-panel-border bg-white p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold text-panel-text">
          {meta ? `${meta.emoji} ${meta.label}` : exam.experienceMood}
        </p>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-panel-blue hover:bg-panel-blue-soft"
        >
          Düzenle
        </button>
      </div>
      {exam.experienceTags?.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {exam.experienceTags.map((tag) => (
            <span
              key={tag}
              className="rounded-lg bg-panel-surface-soft px-2 py-0.5 text-xs font-medium text-panel-text-muted"
            >
              {experienceTagLabel(tag)}
            </span>
          ))}
        </div>
      ) : null}
      {exam.experienceLearningNote ? (
        <p className="mt-2 text-sm leading-snug text-panel-text">
          <span className="font-semibold text-panel-text-muted">Öğrendiğim: </span>
          {exam.experienceLearningNote}
        </p>
      ) : null}
      {exam.experienceNextAction ? (
        <p className="mt-1 text-sm leading-snug text-panel-text">
          <span className="font-semibold text-panel-text-muted">Sonraki hedefim: </span>
          {exam.experienceNextAction}
        </p>
      ) : null}
      {exam.experiencePreviousActionReview ? (
        <p className="mt-1.5 text-xs text-panel-text-muted">
          Önceki hedefimi &ldquo;{previousActionReviewLabel(exam.experiencePreviousActionReview)}&rdquo; uyguladım.
        </p>
      ) : null}
    </div>
  )
}

function ExamCard({
  exam: summary,
  readOnly,
  canEditExperience,
  updateExperience,
  studentId,
  bare = false,
  hideHeader = false,
  fetchMockExam,
  fetchPhoto,
  addPhoto,
  addQuestionPhoto,
  deletePhoto,
  onEdit,
  onDelete,
  onChanged,
}) {
  // hideHeader: Branş İzleme tablosunda satırın kendisi başlık görevi görür; kart sadece detayı
  // (açık hâlde) gösterir.
  const [openState, setOpen] = useState(false)
  const open = hideHeader || openState
  const [photoSubject, setPhotoSubject] = useState(null)
  const [addFor, setAddFor] = useState(null)
  const [manageSubjectId, setManageSubjectId] = useState(null)
  const [detail, setDetail] = useState(summary.subjects?.[0]?.questions ? summary : null)
  const exam = detail || summary
  const manageSubject = manageSubjectId ? exam.subjects.find((s) => s.id === manageSubjectId) : null

  const loadDetail = useCallback(() => {
    if (!fetchMockExam) return
    fetchMockExam(summary.id, studentId)
      .then(setDetail)
      .catch(() => {})
  }, [fetchMockExam, summary.id, studentId])

  useEffect(() => {
    if (!open || detail || !fetchMockExam) return
    let ignore = false
    fetchMockExam(summary.id, studentId)
      .then((full) => {
        if (!ignore) setDetail(full)
      })
      .catch(() => {})
    return () => {
      ignore = true
    }
  }, [open, detail, fetchMockExam, summary.id, studentId])

  const KindIcon = KIND_ICONS[exam.kind] || FileCheck2
  // Denemedeki dersLERden herhangi biri puan/sıra detayı girilmişse tüm satırlarda o sütunlar
  // açılır (eksik olanlar "—" gösterir) — hiçbiri girilmemişse sütunlar hiç açılmaz.
  const showComparisonColumns = exam.subjects.some((s) => s.score != null)

  return (
    <div className={cn('overflow-hidden', bare ? '' : 'panel-card')}>
      {hideHeader ? null : (
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-panel-surface-soft/50"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-panel-blue-soft text-panel-blue">
          <KindIcon size={17} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-semibold text-panel-text">
              {exam.title || mockExamKindLabel(exam.kind)}
            </span>
            <span className="shrink-0 text-xs font-normal text-panel-text-muted">
              {exam.kind === 'genel' ? `${exam.subjects.length} ders` : `${exam.totalQuestions} soru`}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="inline-flex items-center gap-1 text-xs text-panel-text-muted">
              <CalendarDays size={12} aria-hidden="true" /> {formatExamDate(exam.examDate)}
            </span>
            {exam.experienceMood ? (
              <span className="rounded-lg bg-panel-sage-soft px-1.5 py-0.5 text-[10px] font-semibold text-panel-sage">
                Analiz tamamlandı
              </span>
            ) : canEditExperience ? (
              <span className="rounded-lg bg-panel-yellow-soft px-1.5 py-0.5 text-[10px] font-semibold text-panel-yellow">
                Denemeni değerlendir
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <StatPill label="D" value={exam.totalCorrect} tone="bg-panel-green-soft text-panel-green" />
          <StatPill label="Y" value={exam.totalWrong} tone="bg-panel-red-soft text-panel-red" />
          <StatPill label="B" value={exam.totalBlank} tone="bg-panel-surface-soft text-panel-text-muted" />
          <StatPill label="Net" value={exam.net} tone="bg-panel-blue-soft text-panel-blue" />
          <span className={cn('rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums', successTone(exam.successRate))}>
            %{exam.successRate}
          </span>
          {open ? (
            <ChevronDown size={16} className="shrink-0 text-panel-text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight size={16} className="shrink-0 text-panel-text-muted" aria-hidden="true" />
          )}
        </div>
      </button>
      )}

      {open ? (
        <div className={cn('px-4 py-3', hideHeader ? '' : 'border-t border-panel-border')}>
          <div className="flex flex-col">
            {exam.subjects.map((subject) => (
              <SubjectLine
                key={subject.id}
                subject={subject}
                readOnly={readOnly}
                showComparisonColumns={showComparisonColumns}
                onViewPhotos={() => setPhotoSubject(subject)}
                onAddPhoto={addPhoto ? () => setAddFor(subject) : undefined}
                onManageQuestions={addQuestionPhoto ? () => setManageSubjectId(subject.id) : undefined}
              />
            ))}
          </div>
          {exam.overallBranchRank != null || exam.overallSchoolRank != null || exam.overallTurkeyRank != null ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-panel-surface-soft/60 p-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-panel-text-muted">
                Genel Sınav Sırası
              </span>
              {exam.overallBranchRank != null ? (
                <StatPill
                  label="Şube"
                  value={`${exam.overallBranchRank}/${exam.overallBranchRankTotal}`}
                  tone="bg-panel-lilac-soft text-panel-lilac"
                />
              ) : null}
              {exam.overallSchoolRank != null ? (
                <StatPill
                  label="Okul"
                  value={`${exam.overallSchoolRank}/${exam.overallSchoolRankTotal}`}
                  tone="bg-panel-blue-soft text-panel-blue"
                />
              ) : null}
              {exam.overallTurkeyRank != null ? (
                <StatPill
                  label="Türkiye"
                  value={`${exam.overallTurkeyRank}/${exam.overallTurkeyRankTotal}`}
                  tone="bg-panel-sage-soft text-panel-sage"
                />
              ) : null}
            </div>
          ) : null}
          <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
            <ExamComparisonChart exam={exam} />
            <TopicComparisonChart exam={exam} />
          </div>
          {detail ? (
            <div className="mt-3 border-t border-panel-border/60 pt-3">
              <p className="mb-1.5 text-xs font-semibold text-panel-text-muted">Sınav Deneyimi</p>
              <ExperienceSection
                exam={detail}
                canEdit={Boolean(canEditExperience)}
                updateExperience={updateExperience}
                studentId={studentId}
                onChanged={() => {
                  loadDetail()
                  onChanged?.()
                }}
              />
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-panel-border/60 pt-3 text-xs text-panel-text-muted">
            <span>
              Toplam {exam.totalCorrect}D · {exam.totalWrong}Y · {exam.totalBlank}B
            </span>
            {exam.createdByName ? <span>· ekleyen: {exam.createdByName}</span> : null}
            <span className="flex-1" />
            {!readOnly && onEdit ? (
              <button
                type="button"
                onClick={() => onEdit(exam)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold text-panel-blue hover:bg-panel-blue-soft"
              >
                <Pencil size={13} aria-hidden="true" /> Düzenle
              </button>
            ) : null}
            {!readOnly && onDelete ? (
              <button
                type="button"
                onClick={() => onDelete(exam)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold text-panel-red hover:bg-panel-red-soft"
              >
                <Trash2 size={13} aria-hidden="true" /> Sil
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {photoSubject ? (
        <PhotoModal
          questions={(photoSubject.questions || []).filter((q) => q.hasPhoto)}
          fetchPhoto={(id) => fetchPhoto(id, studentId)}
          onClose={() => setPhotoSubject(null)}
          onDelete={
            !readOnly && deletePhoto
              ? async (wrongQuestionId) => {
                  await deletePhoto(wrongQuestionId, studentId)
                  setPhotoSubject(null)
                  loadDetail()
                  onChanged?.()
                }
              : undefined
          }
        />
      ) : null}

      {addFor ? (
        <MistakePhotoCaptureModal
          onClose={() => setAddFor(null)}
          onSave={async (dataUrl) => {
            await addPhoto(summary.id, addFor.id, dataUrl, studentId)
            loadDetail()
            onChanged?.()
          }}
        />
      ) : null}

      {manageSubject ? (
        <QuestionPhotoManagerModal
          subject={manageSubject}
          fetchPhoto={(id) => fetchPhoto(id, studentId)}
          onAddPhoto={async (questionRowId, dataUrl) => {
            await addQuestionPhoto(summary.id, manageSubject.id, questionRowId, dataUrl, studentId)
            loadDetail()
            onChanged?.()
          }}
          onDeletePhoto={
            deletePhoto
              ? async (wrongQuestionId) => {
                  await deletePhoto(wrongQuestionId, studentId)
                  loadDetail()
                  onChanged?.()
                }
              : undefined
          }
          onClose={() => setManageSubjectId(null)}
        />
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ sekmeli izleme görünümü */
// Branş İzleme / Genel Deneme / Etüt ortak görünümü: sekmeler (ders ya da Genel Toplam) →
// analiz kartları → sonuç tablosu (satıra tıklayınca deneme detayı açılır).

const GENEL_TOTAL_KEY = '__genel_toplam__'

function examTime(exam) {
  const t = exam.examDate ? new Date(exam.examDate).getTime() : NaN
  return Number.isNaN(t) ? 0 : t
}

function examTitle(exam) {
  return exam.title || mockExamKindLabel(exam.kind) || ''
}

// Kronolojik (eski → yeni) karşılaştırma; aynı tarihte deneme adı artan. Liste ters çevrilince tablo
// "tarih azalan, aynı tarihte ad azalan" (Test 7, Test 6…) görünür.
function compareChrono(a, b) {
  const diff = examTime(a.exam) - examTime(b.exam)
  if (diff !== 0) return diff
  return examTitle(a.exam).localeCompare(examTitle(b.exam), 'tr', { numeric: true })
}

function round1(value) {
  return Math.round(value * 10) / 10
}

function examTotalsStats(exam) {
  return {
    correct: exam.totalCorrect,
    wrong: exam.totalWrong,
    blank: exam.totalBlank,
    net: exam.net,
    successRate: exam.successRate,
    totalQuestions: exam.totalQuestions,
  }
}

function subjectStats(subject) {
  const totalQuestions = subject.totalQuestions ?? subject.correct + subject.wrong + subject.blank
  return {
    correct: subject.correct,
    wrong: subject.wrong,
    blank: subject.blank,
    net: subject.net ?? computeNet(subject.correct, subject.wrong),
    successRate:
      subject.successRate ?? (totalQuestions > 0 ? Math.round((subject.correct / totalQuestions) * 1000) / 10 : 0),
    totalQuestions,
  }
}

function finalizeGroup(group) {
  const sum = group.rows.reduce(
    (acc, { stats }) => ({
      totalQuestions: acc.totalQuestions + stats.totalQuestions,
      correct: acc.correct + stats.correct,
      wrong: acc.wrong + stats.wrong,
      blank: acc.blank + stats.blank,
    }),
    { totalQuestions: 0, correct: 0, wrong: 0, blank: 0 },
  )
  return {
    ...group,
    ...sum,
    successRate: sum.totalQuestions > 0 ? Math.round((sum.correct / sum.totalQuestions) * 1000) / 10 : 0,
  }
}

// Tür bazında sekme grupları. Branş/Etüt: derse göre (alfabetik). Genel: "Genel Toplam" + dersler
// (denemedeki ders sırasıyla — LGS şablonu).
function buildMonitorGroups(kind, exams) {
  const map = new Map()
  const push = (key, label, row) => {
    let entry = map.get(key)
    if (!entry) {
      entry = { key, label, rows: [] }
      map.set(key, entry)
    }
    entry.rows.push(row)
  }

  if (kind === 'genel') {
    exams.forEach((exam) => {
      push(GENEL_TOTAL_KEY, 'Genel Toplam', { exam, stats: examTotalsStats(exam) })
      ;(exam.subjects || []).forEach((subject) => {
        const name = subject.subjectName || 'Ders belirtilmemiş'
        push(name, name, { exam, stats: subjectStats(subject) })
      })
    })
    return [...map.values()].map(finalizeGroup)
  }

  exams.forEach((exam) => {
    const name = exam.subjects[0]?.subjectName || 'Ders belirtilmemiş'
    push(name, name, { exam, stats: examTotalsStats(exam) })
  })
  return [...map.values()].map(finalizeGroup).sort((a, b) => a.label.localeCompare(b.label, 'tr'))
}

// LGS ders katsayıları (2026 LGS: Türkçe/Matematik/Fen 4, İnkılap/Din/İngilizce 1; en fazla 270
// ağırlıklı net). Puan, MEB'in standart puan hesabına yakın yaygın doğrusal yaklaşımla tahmin edilir:
// 194.752082 + ağırlıklı net × 1.1305478 (270 ağırlıklı net = 500). Gerçek kurum raporlarındaki puanlarla
// birkaç puan içinde örtüşür; resmi hesap değildir.
const LGS_SUBJECTS = [
  { key: 'turkce', label: 'Türkçe', coef: 4, match: (n) => n.includes('türkçe') },
  { key: 'matematik', label: 'Matematik', coef: 4, match: (n) => n.includes('matematik') },
  { key: 'fen', label: 'Fen Bilimleri', coef: 4, match: (n) => n.includes('fen') },
  { key: 'inkilap', label: 'İnkılap', coef: 1, match: (n) => n.includes('inkılap') },
  { key: 'din', label: 'Din Kültürü', coef: 1, match: (n) => n.includes('din kültürü') },
  { key: 'ingilizce', label: 'İngilizce', coef: 1, match: (n) => n.includes('ingilizce') },
]
const LGS_BASE_SCORE = 194.752082
const LGS_NET_MULTIPLIER = 1.1305478

// Tüm genel denemelerde her LGS dersinin ortalama netini alıp katsayılarla tahmini LGS puanı hesaplar.
// Herhangi bir LGS dersi hiç girilmemişse null döner.
function computeLgsEstimate(exams) {
  const sums = new Map(LGS_SUBJECTS.map((s) => [s.key, { total: 0, count: 0 }]))
  exams.forEach((exam) => {
    ;(exam.subjects || []).forEach((subject) => {
      const name = (subject.subjectName || '').toLocaleLowerCase('tr')
      const def = LGS_SUBJECTS.find((s) => s.match(name))
      if (!def) return
      const entry = sums.get(def.key)
      entry.total += subjectStats(subject).net
      entry.count += 1
    })
  })
  let weightedNet = 0
  for (const def of LGS_SUBJECTS) {
    const entry = sums.get(def.key)
    if (!entry.count) return null
    weightedNet += (entry.total / entry.count) * def.coef
  }
  const score = Math.min(500, LGS_BASE_SCORE + weightedNet * LGS_NET_MULTIPLIER)
  return { score: Math.round(score * 100) / 100, weightedNet: round1(weightedNet) }
}

function DeltaBadge({ value, suffix = '' }) {
  if (value == null) return <span className="text-panel-text-muted">—</span>
  const rounded = round1(value)
  if (rounded === 0) return <span className="font-semibold text-panel-text-muted tabular-nums">0{suffix}</span>
  const up = rounded > 0
  return (
    <span className={cn('font-semibold tabular-nums', up ? 'text-panel-green' : 'text-panel-red')}>
      {up ? '▲' : '▼'} {Math.abs(rounded)}
      {suffix}
    </span>
  )
}

// Değişim / gidişat ölçütü: soru sayısı sabit olan Branş İzleme ve Genel Deneme'de net; soru
// sayısı her etütte farklı olduğu için (7 soruluk test ile 64 soruluk test) Etüt'te net farkı
// anlamsız olur — orada başarı yüzdesi (puan) farkı kullanılır.
function trendMetric(byRate) {
  return byRate
    ? { value: (row) => row.stats.successRate, unit: 'başarı', suffix: ' puan' }
    : { value: (row) => row.stats.net, unit: 'net', suffix: ' net' }
}

function MonitorStatCard({ label, value, hint, tone }) {
  return (
    <div className="panel-card flex flex-col gap-1 px-4 py-3">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-panel-text-muted">{label}</span>
      <span className={cn('text-2xl font-bold tabular-nums leading-tight', tone || 'text-panel-text')}>{value}</span>
      {hint ? <span className="text-xs text-panel-text-muted">{hint}</span> : null}
    </div>
  )
}

function MonitorAnalysis({ group, countLabel, lgsEstimate, byRate = false }) {
  // Kronolojik (eski → yeni) sıra: değişim ve son deneme hesapları için.
  const chrono = [...group.rows].sort(compareChrono)
  const count = chrono.length
  const avgNet = count ? round1(chrono.reduce((s, r) => s + r.stats.net, 0) / count) : 0
  const avgQuestions = count ? round1(group.totalQuestions / count) : 0
  const metric = trendMetric(byRate)
  const best = chrono.reduce((acc, r) => (acc == null || metric.value(r) > metric.value(acc) ? r : acc), null)
  const last = chrono[count - 1]
  const prev = count > 1 ? chrono[count - 2] : null
  const half = Math.floor(count / 2)
  const avgOf = (rows) => rows.reduce((s, r) => s + metric.value(r), 0) / rows.length
  const trend = count >= 4 ? avgOf(chrono.slice(count - half)) - avgOf(chrono.slice(0, half)) : null
  const showMetric = (row) => (byRate ? `%${row.stats.successRate}` : row.stats.net)
  const blankRate = group.totalQuestions ? Math.round((group.blank / group.totalQuestions) * 100) : 0

  return (
    <div className={cn('grid grid-cols-2 gap-3', lgsEstimate ? 'sm:grid-cols-4 xl:grid-cols-7' : 'sm:grid-cols-3 xl:grid-cols-6')}>
      <MonitorStatCard label={countLabel} value={count} hint={`${group.totalQuestions} soru`} />
      <MonitorStatCard
        label="Ortalama Net"
        value={avgNet}
        hint={`ortalama ${avgQuestions} soru üzerinden`}
        tone="text-panel-blue"
      />
      <MonitorStatCard
        label="Başarı"
        value={`%${group.successRate}`}
        hint={`D ${group.correct} · Y ${group.wrong} · B ${group.blank}`}
        tone={
          group.successRate >= 85 ? 'text-panel-green' : group.successRate >= 60 ? 'text-panel-yellow' : 'text-panel-red'
        }
      />
      <MonitorStatCard
        label={byRate ? 'En Yüksek Başarı' : 'En Yüksek Net'}
        value={best ? showMetric(best) : '—'}
        hint={best ? formatExamDate(best.exam.examDate) : undefined}
        tone="text-panel-green"
      />
      <MonitorStatCard
        label={byRate ? 'Son Başarı' : 'Son Net'}
        value={last ? showMetric(last) : '—'}
        hint={
          prev ? (
            <span>
              bir öncekine göre <DeltaBadge value={metric.value(last) - metric.value(prev)} suffix={metric.suffix} />
            </span>
          ) : (
            formatExamDate(last?.exam.examDate)
          )
        }
      />
      <MonitorStatCard
        label="Gidişat"
        value={trend == null ? '—' : <DeltaBadge value={trend} suffix={metric.suffix} />}
        hint={
          trend == null
            ? 'en az 4 sonuç gerekir'
            : `son ${half} sonucun ${metric.unit} ortalaması, ilk ${half} sonucunkine göre · boş %${blankRate}`
        }
      />
      {lgsEstimate ? (
        <MonitorStatCard
          label="LGS Tahmini"
          value={lgsEstimate.score.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          tone="text-panel-blue"
        />
      ) : null}
    </div>
  )
}

function MonitorResultsTable({ group, cardProps, canEditExperience, showQuestionCount, byRate = false }) {
  const [openId, setOpenId] = useState(null)
  const metric = trendMetric(byRate)
  const rows = useMemo(() => {
    const { value } = trendMetric(byRate)
    const chrono = [...group.rows].sort(compareChrono)
    const withDelta = chrono.map((row, i) => ({ ...row, delta: i > 0 ? value(row) - value(chrono[i - 1]) : null }))
    return withDelta.reverse() // tabloda en yeni üstte
  }, [group.rows, byRate])

  const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-panel-text-muted'
  const td = 'px-3 py-2.5 tabular-nums'
  const colCount = showQuestionCount ? 10 : 9

  return (
    <div className="panel-card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] text-sm">
          <thead className="border-b border-panel-border bg-panel-surface-soft/40">
            <tr>
              <th className={th}>Tarih</th>
              <th className={th}>Deneme</th>
              {showQuestionCount ? <th className={cn(th, 'text-center')}>Soru</th> : null}
              <th className={cn(th, 'text-center')}>D</th>
              <th className={cn(th, 'text-center')}>Y</th>
              <th className={cn(th, 'text-center')}>B</th>
              <th className={cn(th, 'text-center')}>Net</th>
              <th className={cn(th, 'text-center')}>Başarı</th>
              <th
                className={cn(th, 'text-center')}
                title={`Bir önceki sonuca göre ${metric.unit} farkı`}
              >
                Değişim
                <span className="block text-[10px] font-medium normal-case tracking-normal">
                  önceki sınava göre {metric.unit}
                </span>
              </th>
              <th className={cn(th, 'w-8')}>
                <span className="sr-only">Detay</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-panel-border/60">
            {rows.map(({ exam, stats, delta }) => {
              const isOpen = openId === exam.id
              return (
                <Fragment key={exam.id}>
                  <tr
                    onClick={() => setOpenId(isOpen ? null : exam.id)}
                    className={cn(
                      'cursor-pointer transition-colors hover:bg-panel-surface-soft/50',
                      isOpen && 'bg-panel-surface-soft/50',
                    )}
                  >
                    <td className={cn(td, 'whitespace-nowrap text-panel-text-muted')}>{formatExamDate(exam.examDate)}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-panel-text">{exam.title || mockExamKindLabel(exam.kind)}</span>
                        {exam.experienceMood ? (
                          <span className="rounded-lg bg-panel-sage-soft px-1.5 py-0.5 text-[10px] font-semibold text-panel-sage">
                            Analiz tamamlandı
                          </span>
                        ) : canEditExperience ? (
                          <span className="rounded-lg bg-panel-yellow-soft px-1.5 py-0.5 text-[10px] font-semibold text-panel-yellow">
                            Denemeni değerlendir
                          </span>
                        ) : null}
                      </div>
                    </td>
                    {showQuestionCount ? (
                      <td className={cn(td, 'text-center text-panel-text-muted')}>{stats.totalQuestions}</td>
                    ) : null}
                    <td className={cn(td, 'text-center font-semibold text-panel-green')}>{stats.correct}</td>
                    <td className={cn(td, 'text-center font-semibold text-panel-red')}>{stats.wrong}</td>
                    <td className={cn(td, 'text-center text-panel-text-muted')}>{stats.blank}</td>
                    <td className={cn(td, 'text-center font-bold text-panel-blue')}>{stats.net}</td>
                    <td className={cn(td, 'text-center')}>
                      <span className={cn('rounded-lg px-2 py-0.5 text-xs font-semibold', successTone(stats.successRate))}>
                        %{stats.successRate}
                      </span>
                    </td>
                    <td className={cn(td, 'text-center text-xs')}>
                      <DeltaBadge value={delta} suffix={byRate ? ' puan' : ''} />
                    </td>
                    <td className="px-2 py-2.5 text-panel-text-muted">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-label={isOpen ? 'Detayı kapat' : 'Detayı aç'}
                        className="flex items-center"
                      >
                        {isOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                      </button>
                    </td>
                  </tr>
                  {isOpen ? (
                    <tr>
                      <td colSpan={colCount} className="bg-panel-surface-soft/20 p-0">
                        <ExamCard {...cardProps(exam)} key={exam.id} bare hideHeader />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function MockExamMonitoringView({ kind, exams, cardProps, canEditExperience }) {
  const { authUser } = useAuth()
  // LGS tahmini yalnızca veli ve admin görür; öğrenci (ve öğretmen) görmez. Veli/admin öğrenci
  // hesabına geçmişse (actingParent/actingAdmin) yine görünür.
  const canSeeLgsEstimate = Boolean(
    authUser?.role === 'ebeveyn' || authUser?.isAdmin || authUser?.actingAdmin || authUser?.actingParent,
  )
  const groups = useMemo(() => buildMonitorGroups(kind, exams), [kind, exams])
  const lgsEstimate = useMemo(
    () => (kind === 'genel' && canSeeLgsEstimate ? computeLgsEstimate(exams) : null),
    [kind, exams, canSeeLgsEstimate],
  )
  const [activeKey, setActiveKey] = useState(null)
  const current = groups.find((g) => g.key === activeKey) || groups[0]
  if (!current) return null

  return (
    <div className="flex flex-col gap-4">
      <div className="-mx-1 overflow-x-auto px-1">
        <div className="flex w-max gap-1 border-b border-panel-border">
          {groups.map((group) => {
            const selected = group.key === current.key
            return (
              <button
                key={group.key}
                type="button"
                aria-pressed={selected}
                onClick={() => setActiveKey(group.key)}
                className={cn(
                  '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-semibold transition-colors',
                  selected
                    ? 'border-panel-blue text-panel-blue'
                    : 'border-transparent text-panel-text-muted hover:text-panel-text',
                )}
              >
                {group.label}
                <span className="ml-1.5 text-xs font-medium tabular-nums opacity-70">({group.rows.length})</span>
              </button>
            )
          })}
        </div>
      </div>

      <MonitorAnalysis
        group={current}
        countLabel={kind === 'etut' ? 'Etüt Sayısı' : 'Deneme Sayısı'}
        lgsEstimate={current.key === GENEL_TOTAL_KEY ? lgsEstimate : null}
        byRate={kind === 'etut'}
      />
      <MonitorResultsTable
        key={current.key}
        group={current}
        cardProps={cardProps}
        canEditExperience={canEditExperience}
        showQuestionCount={kind !== 'brans'}
        byRate={kind === 'etut'}
      />
    </div>
  )
}

/* ------------------------------------------------------------------ kuruma göre gruplama (Genel Deneme) */
// Genel denemeler sınavı yapan kuruma göre açılır-kapanır kartlara ayrılır. Kurum ayrı bir alanda
// tutulmadığı için başlık + okul/kurum etiketinden çıkarılır. Sıra önemli: "MEBİ 01" Bilfen okul
// etiketiyle kayıtlı olduğundan Mebi kontrolü Bilfen'den önce yapılır.
const EXAM_PROVIDERS = [
  { key: 'bilfen', label: 'Bilfen Okulları', match: (t) => t.includes('bilfen') || t.includes('izleme değ') },
  { key: 'ada', label: 'Ada Sınav', match: (t) => t.includes('ada sınav') || t.includes('ada eğitim') },
  { key: 'mebi', label: 'Mebi', match: (t) => t.includes('mebi') },
]
const PROVIDER_MATCH_ORDER = ['mebi', 'ada', 'bilfen']
const OTHER_PROVIDER = { key: 'diger', label: 'Diğer' }

function examProviderKey(exam) {
  const text = `${exam.title || ''} ${exam.schoolLabel || ''}`.toLocaleLowerCase('tr')
  const found = PROVIDER_MATCH_ORDER.map((k) => EXAM_PROVIDERS.find((p) => p.key === k)).find((p) => p.match(text))
  return found ? found.key : OTHER_PROVIDER.key
}

function buildProviderGroups(exams) {
  const byKey = new Map()
  exams.forEach((exam) => {
    const key = examProviderKey(exam)
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(exam)
  })
  return [...EXAM_PROVIDERS, OTHER_PROVIDER]
    .filter((p) => byKey.has(p.key))
    .map((p) => {
      const list = byKey.get(p.key)
      const chrono = [...list].sort((a, b) => examTime(a) - examTime(b))
      const count = list.length
      const totals = list.reduce(
        (acc, e) => ({ q: acc.q + e.totalQuestions, c: acc.c + e.totalCorrect }),
        { q: 0, c: 0 },
      )
      const last = chrono[count - 1]
      const best = list.reduce((acc, e) => (acc == null || e.net > acc.net ? e : acc), null)
      return {
        ...p,
        exams: list,
        count,
        avgNet: round1(list.reduce((s, e) => s + e.net, 0) / count),
        successRate: totals.q ? Math.round((totals.c / totals.q) * 1000) / 10 : 0,
        bestNet: best?.net,
        lastNet: last?.net,
        lastDelta: count > 1 ? last.net - chrono[count - 2].net : null,
        lastDate: last?.examDate,
        firstDate: chrono[0]?.examDate,
      }
    })
}

function ProviderHeaderStat({ label, children }) {
  return (
    <div className="flex flex-col">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-panel-text-muted">{label}</span>
      <span className="text-sm font-bold tabular-nums text-panel-text">{children}</span>
    </div>
  )
}

function ProviderGroupCard({ group, defaultOpen, cardProps, canEditExperience }) {
  const [open, setOpen] = useState(defaultOpen)
  const range =
    group.count > 1
      ? `${formatExamDate(group.firstDate)} – ${formatExamDate(group.lastDate)}`
      : formatExamDate(group.lastDate)
  return (
    <section className="panel-card overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-col gap-3 px-4 py-3 text-left transition-colors hover:bg-panel-surface-soft/40 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-center gap-2">
          {open ? (
            <ChevronDown size={18} className="shrink-0 text-panel-text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight size={18} className="shrink-0 text-panel-text-muted" aria-hidden="true" />
          )}
          <div className="flex flex-col">
            <span className="text-base font-bold text-panel-text">{group.label}</span>
            <span className="text-xs text-panel-text-muted">{range}</span>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-x-5 gap-y-2 pl-7 sm:flex sm:items-center sm:gap-6 sm:pl-0">
          <ProviderHeaderStat label="Deneme">{group.count}</ProviderHeaderStat>
          <ProviderHeaderStat label="Ort. Net">
            <span className="text-panel-blue">{group.avgNet}</span>
          </ProviderHeaderStat>
          <ProviderHeaderStat label="Başarı">
            <span className={cn('rounded-lg px-1.5 py-0.5 text-xs', successTone(group.successRate))}>
              %{group.successRate}
            </span>
          </ProviderHeaderStat>
          <ProviderHeaderStat label="En Yüksek">
            <span className="text-panel-green">{group.bestNet ?? '—'}</span>
          </ProviderHeaderStat>
          <ProviderHeaderStat label="Son Net">
            {group.lastNet ?? '—'}
            {group.lastDelta != null ? (
              <span className="ml-1 text-xs">
                <DeltaBadge value={group.lastDelta} />
              </span>
            ) : null}
          </ProviderHeaderStat>
        </div>
      </button>
      {open ? (
        <div className="border-t border-panel-border bg-panel-surface-soft/20 p-3 sm:p-4">
          <MockExamMonitoringView
            kind="genel"
            exams={group.exams}
            cardProps={cardProps}
            canEditExperience={canEditExperience}
          />
        </div>
      ) : null}
    </section>
  )
}

function MockExamProviderGroups({ exams, cardProps, canEditExperience }) {
  const groups = useMemo(() => buildProviderGroups(exams), [exams])
  // En son deneme hangi kurumdaysa o kart açık başlar; diğerleri kapalı.
  const latestKey = useMemo(() => {
    const latest = [...exams].sort((a, b) => examTime(b) - examTime(a))[0]
    return latest ? examProviderKey(latest) : null
  }, [exams])
  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <ProviderGroupCard
          key={group.key}
          group={group}
          defaultOpen={group.key === latestKey}
          cardProps={cardProps}
          canEditExperience={canEditExperience}
        />
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ ana görünüm */

export default function MockExamsView({
  readOnly = false,
  canEditExperience = false,
  studentId,
  embedded = false,
  fetchMockExams,
  fetchMockExam,
  fetchPhoto,
  createMockExam,
  updateMockExam,
  updateExperience,
  deleteMockExam,
  addPhoto,
  addQuestionPhoto,
  deletePhoto,
  fetchTopicSuggestions,
  fetchTopicStats,
  fetchGrowthSummary,
  // true: "Denemeler / Konu Analizi / Deneme Gelişimi" seçicisi gizlenir, yalnızca deneme listesi
  // gösterilir (öğretmenin öğrenciye özel "Sınav Sonuçları" sayfası).
  hideViewToggle = false,
}) {
  const [exams, setExams] = useState(null)
  const [error, setError] = useState('')
  const [drawer, setDrawer] = useState(null) // { existing? | initialKind? }
  const [submitting, setSubmitting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [activeKind, setActiveKind] = useState(MOCK_EXAM_KINDS[0].value)
  const [view, setView] = useState('list') // 'list' | 'topics' | 'growth'

  // Sekme başına: o türdeki denemeler + adet + (Genel Deneme'de) ortalama başarı %.
  const kindGroups = useMemo(() => {
    const list = exams || []
    return MOCK_EXAM_KINDS.map((meta) => {
      const kindExams = list.filter((exam) => exam.kind === meta.value)
      const avgSuccess = kindExams.length
        ? Math.round(kindExams.reduce((sum, exam) => sum + exam.successRate, 0) / kindExams.length)
        : null
      return { ...meta, exams: kindExams, count: kindExams.length, avgSuccess }
    })
  }, [exams])

  const activeGroup = kindGroups.find((group) => group.value === activeKind) || kindGroups[0]

  const load = useCallback(() => {
    setError('')
    fetchMockExams(studentId)
      .then(setExams)
      .catch((err) => setError(err.message))
  }, [fetchMockExams, studentId])

  const loadTopicStats = useCallback(() => fetchTopicStats(studentId), [fetchTopicStats, studentId])
  const loadGrowthSummary = useCallback(() => fetchGrowthSummary(studentId), [fetchGrowthSummary, studentId])

  useEffect(() => {
    load()
  }, [load])

  const handleSubmit = async (payload) => {
    setSubmitting(true)
    try {
      const body = studentId ? { ...payload, studentId } : payload
      if (drawer?.existing) {
        await updateMockExam(drawer.existing.id, body, studentId)
      } else {
        await createMockExam(body)
      }
      setDrawer(null)
      load()
    } catch (err) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async () => {
    const target = confirmDelete
    setConfirmDelete(null)
    try {
      await deleteMockExam(target.id, studentId)
      load()
    } catch (err) {
      setError(err.message)
    }
  }

  // Kartlar liste özetini taşıyor; görselleri göstermek için detay (questions) gerekli.
  const openEdit = async (exam) => {
    try {
      const detail = fetchMockExam ? await fetchMockExam(exam.id, studentId) : exam
      setDrawer({ existing: detail })
    } catch (err) {
      setError(err.message)
    }
  }

  const openNew = () => setDrawer({ initialKind: activeKind })

  const addButton =
    !readOnly && exams ? (
      <Button onClick={openNew}>
        <Plus size={16} /> Yeni Deneme Ekle
      </Button>
    ) : null

  const tabs =
    exams === null ? null : (
      <div className="-mx-1 overflow-x-auto px-1">
        <div className="flex w-max gap-2">
          {kindGroups.map((group) => {
            const selected = group.value === activeGroup.value
            return (
              <button
                key={group.value}
                type="button"
                aria-pressed={selected}
                onClick={() => setActiveKind(group.value)}
                className={cn(
                  'shrink-0 rounded-xl border px-3.5 py-2 text-sm font-semibold transition-colors',
                  selected
                    ? 'border-panel-blue bg-panel-blue text-white shadow-sm'
                    : 'border-panel-border bg-panel-surface text-panel-text-muted hover:bg-panel-surface-soft',
                )}
              >
                {group.label}
                <span className={cn('ml-1.5 tabular-nums', selected ? 'text-white/80' : 'text-panel-text-muted/80')}>
                  ({group.count}
                  {group.value === 'genel' && group.avgSuccess !== null ? ` · %${group.avgSuccess}` : ''})
                </span>
              </button>
            )
          })}
        </div>
      </div>
    )

  const body = (() => {
    if (error && exams === null) {
      return <div className="rounded-xl bg-panel-red-soft px-4 py-3 text-sm text-panel-red">{error}</div>
    }
    if (exams === null) return <LoadingState label="Deneme sınavları yükleniyor…" />
    if (!activeGroup.exams.length) {
      return (
        <EmptyState
          icon={FileCheck2}
          title={`${activeGroup.label} sonucu yok`}
          description={
            readOnly
              ? 'Bu öğrenci için bu türde kayıtlı deneme sonucu bulunmuyor.'
              : `${activeGroup.label} sonuçlarını buradan ekleyebilirsin.`
          }
          action={readOnly ? undefined : addButton}
        />
      )
    }
    const errorBanner = error ? (
      <div className="rounded-xl bg-panel-red-soft px-4 py-2 text-sm text-panel-red">{error}</div>
    ) : null

    const cardProps = (exam) => ({
      key: exam.id,
      exam,
      readOnly,
      canEditExperience,
      updateExperience,
      studentId,
      fetchMockExam,
      fetchPhoto,
      addPhoto,
      addQuestionPhoto,
      deletePhoto,
      onEdit: openEdit,
      onDelete: setConfirmDelete,
      onChanged: load,
    })

    // Tüm türler: sekmeler (ders / Genel Toplam) → analiz kartları → sonuç tablosu.
    return (
      <div className="flex flex-col gap-4">
        {errorBanner}
        {activeGroup.value === 'genel' ? (
          <MockExamProviderGroups
            exams={activeGroup.exams}
            cardProps={cardProps}
            canEditExperience={canEditExperience}
          />
        ) : (
          <MockExamMonitoringView
            key={activeGroup.value}
            kind={activeGroup.value}
            exams={activeGroup.exams}
            cardProps={cardProps}
            canEditExperience={canEditExperience}
          />
        )}
      </div>
    )
  })()

  const viewOptions = [
    { value: 'list', label: 'Denemeler' },
    fetchTopicStats ? { value: 'topics', label: 'Konu Analizi' } : null,
    fetchGrowthSummary ? { value: 'growth', label: 'Deneme Gelişimi' } : null,
  ].filter(Boolean)

  const viewToggle = !hideViewToggle && viewOptions.length > 1 ? (
    <div className="flex flex-wrap gap-1.5 rounded-xl bg-panel-surface-soft p-1">
      {viewOptions.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={view === opt.value}
          onClick={() => setView(opt.value)}
          className={cn(
            'rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors',
            view === opt.value ? 'bg-panel-surface text-panel-text shadow-sm' : 'text-panel-text-muted hover:text-panel-text',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  ) : null

  return (
    <div className="flex flex-col gap-4">
      {embedded ? (
        addButton && activeGroup.exams.length && view === 'list' ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {viewToggle}
            {addButton}
          </div>
        ) : viewToggle ? (
          <div className="flex justify-start">{viewToggle}</div>
        ) : null
      ) : (
        <PageHeader
          title="Deneme Sınavları"
          subtitle="Branş İzleme, Genel Deneme ve Etüt sonuçları."
          actions={view === 'list' && activeGroup.exams.length ? addButton : null}
        />
      )}

      {!embedded && viewToggle ? viewToggle : null}

      {view === 'topics' ? (
        <MockExamTopicAnalysis fetchTopicStats={loadTopicStats} />
      ) : view === 'growth' ? (
        <MockExamGrowthSummary fetchGrowthSummary={loadGrowthSummary} canEditExperience={canEditExperience} />
      ) : (
        <>
          {tabs}
          {body}
        </>
      )}

      {drawer ? (
        <ExamDrawer
          existing={drawer.existing}
          initialKind={drawer.initialKind}
          studentId={studentId}
          fetchTopicSuggestions={fetchTopicSuggestions}
          submitting={submitting}
          onClose={() => setDrawer(null)}
          onSubmit={handleSubmit}
        />
      ) : null}

      {confirmDelete ? (
        <ConfirmationDialog
          title="Deneme silinsin mi?"
          description="Bu denemenin sonuçları ve yüklenen hata görselleri kalıcı olarak silinecek."
          confirmLabel="Sil"
          onConfirm={handleDelete}
          onCancel={() => setConfirmDelete(null)}
        />
      ) : null}
    </div>
  )
}

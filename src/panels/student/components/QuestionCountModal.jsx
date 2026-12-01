import { useState } from 'react'
import { X } from 'lucide-react'
import useTaskDurationPrompt from './useTaskDurationPrompt'

function buildResultMessage({ task, completedQuestionCount, status }) {
  if (task.targetQuestionCount && completedQuestionCount < task.targetQuestionCount) {
    const remaining = task.targetQuestionCount - completedQuestionCount
    return `${task.targetQuestionCount} sorudan ${completedQuestionCount}'ini çözdün. Kalan ${remaining} soruyu yeniden planlayabiliriz.`
  }
  if (status === 'kismen-tamamlandi') {
    return 'Bugün çözebildiğin kadarını tamamladın. Kalan kısmı uygun bir güne birlikte yerleştirebiliriz.'
  }
  return 'Emeğini görüyoruz. Çözmeye devam ettikçe hedefe yaklaşıyorsun.'
}

export default function QuestionCountModal({ task, onSave, onClose }) {
  const [completedQuestionCount, setCompletedQuestionCount] = useState(0)
  const [result, setResult] = useState(null)
  const { askDuration, durationPrompt } = useTaskDurationPrompt()

  const max = task.targetQuestionCount || undefined

  const handleChange = (event) => {
    const value = Number(event.target.value)
    const clamped = max ? Math.min(max, Math.max(0, value)) : Math.max(0, value)
    setCompletedQuestionCount(clamped)
  }

  const handleSubmit = async (status) => {
    // İsteğe bağlı "kaç dakika sürdü?" sorusu; girilen dakika kayıtla birlikte gönderilir.
    const spentMinutes = await askDuration(task)
    onSave({ completedQuestionCount, status, spentMinutes })
    setResult(buildResultMessage({ task, completedQuestionCount, status }))
  }

  if (result) {
    return (
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4">
        <div className="w-full max-w-md rounded-t-3xl border border-panel-border bg-panel-surface p-5 text-center shadow-panel-1 sm:rounded-2xl sm:p-6">
          <p className="text-base text-panel-text">{result}</p>
          <button
            type="button"
            onClick={onClose}
            className="mt-5 w-full rounded-xl bg-student-theme-primary px-4 py-3 text-base font-semibold text-student-theme-button-text hover:bg-student-theme-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-student-theme-primary"
          >
            Kapat
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-panel-border bg-panel-surface p-5 shadow-panel-1 sm:rounded-2xl sm:p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-panel-text">Soru İlerlemesi</h2>
          <button type="button" aria-label="Kapat" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-panel-text-muted">
              Kaç soru çözdün?{max ? ` (Toplam: ${max})` : ''}
            </span>
            <input
              type="number"
              min="0"
              max={max}
              value={completedQuestionCount}
              onChange={handleChange}
              className="rounded-xl border border-panel-border p-3 text-base text-panel-text"
            />
          </label>

          <div className="flex flex-col gap-2 min-[420px]:flex-row">
            <button
              type="button"
              onClick={() => handleSubmit('tamamlandi')}
              className="flex-1 rounded-xl bg-student-theme-primary px-4 py-3 text-base font-semibold text-student-theme-button-text hover:bg-student-theme-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-student-theme-primary"
            >
              Tamamladım
            </button>
            <button
              type="button"
              onClick={() => handleSubmit('kismen-tamamlandi')}
              className="flex-1 rounded-xl border border-panel-border px-4 py-3 text-base font-medium text-panel-text"
            >
              Kısmen Tamamladım
            </button>
          </div>
        </div>
      </div>
      {durationPrompt}
    </div>
  )
}

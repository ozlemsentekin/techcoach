import { useState } from 'react'
import { Timer, X } from 'lucide-react'

const MAX_MINUTES = 24 * 60

// Görev kaydedildikten sonra "Bu görev kaç dakika sürdü?" sorusu. Zorunlu değil:
// "Atla" ya da boş bırakıp kapatmak süreyi kaydetmez.
export default function TaskDurationPrompt({
  initialMinutes,
  onSubmit,
  onSkip,
  onClear,
  title = 'Bu görev kaç dakika sürdü?',
  description = 'İstersen görevi tamamlama süreni gir. Zorunlu değil.',
}) {
  const [value, setValue] = useState(initialMinutes ? String(initialMinutes) : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const minutes = Number(value)
  const isValid = value.trim() !== '' && Number.isInteger(minutes) && minutes > 0 && minutes <= MAX_MINUTES

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!value.trim()) {
      onSkip()
      return
    }
    if (!isValid) {
      setError(`1 ile ${MAX_MINUTES} arasında bir dakika değeri girin.`)
      return
    }
    setSaving(true)
    setError('')
    try {
      await onSubmit(minutes)
    } catch (err) {
      setError(err?.message || 'Süre kaydedilemedi.')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-duration-title"
        className="w-full max-w-sm rounded-2xl border border-panel-border bg-panel-surface p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-student-theme-soft text-student-theme-text">
              <Timer size={18} aria-hidden="true" />
            </span>
            <h2 id="task-duration-title" className="text-base font-semibold text-panel-text">
              {title}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Atla"
            onClick={onSkip}
            disabled={saving}
            className="text-panel-text-muted hover:text-panel-text"
          >
            <X size={18} />
          </button>
        </div>

        <p className="mt-2 text-sm text-panel-text-muted">{description}</p>

        <div className="mt-4 flex items-center gap-2">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_MINUTES}
            step={1}
            autoFocus
            value={value}
            onChange={(event) => {
              setValue(event.target.value)
              setError('')
            }}
            placeholder="Örn: 40"
            aria-label="Süre (dakika)"
            className="w-full rounded-xl border border-panel-border bg-panel-surface px-3 py-2 text-sm text-panel-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-student-theme-primary"
          />
          <span className="shrink-0 text-sm font-semibold text-panel-text-muted">dakika</span>
        </div>

        {error ? <p className="mt-2 text-xs text-panel-red">{error}</p> : null}

        {onClear && initialMinutes ? (
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true)
              setError('')
              try {
                await onClear()
              } catch (err) {
                setError(err?.message || 'Süre silinemedi.')
                setSaving(false)
              }
            }}
            className="mt-3 text-xs font-semibold text-panel-red underline underline-offset-4 disabled:opacity-60"
          >
            Süreyi sil
          </button>
        ) : null}

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onSkip}
            disabled={saving}
            className="flex-1 rounded-xl border border-panel-border px-4 py-2.5 text-sm font-semibold text-panel-text-muted hover:bg-panel-surface-soft disabled:opacity-60"
          >
            Atla
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex-1 rounded-xl bg-student-theme-primary px-4 py-2.5 text-sm font-semibold text-student-theme-button-text hover:bg-student-theme-hover disabled:opacity-60"
          >
            {saving ? 'Kaydediliyor...' : 'Kaydet'}
          </button>
        </div>
      </form>
    </div>
  )
}

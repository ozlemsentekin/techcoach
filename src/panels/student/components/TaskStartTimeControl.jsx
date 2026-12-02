import { useState } from 'react'
import { Check, Clock, Loader2, Pencil, X } from 'lucide-react'

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

function currentTimeHHMM() {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

// Görev kartında öğrencinin göreve başladığı saati not olarak girmesi. Zorunlu değil; ara
// verilmiş olabileceği için görev süresi bundan hesaplanmaz (süre tamamlarken ayrıca sorulur).
export default function TaskStartTimeControl({ task, onSave, readOnly = false }) {
  const value = task.actualStartTime || ''
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const stop = (event) => event.stopPropagation()

  const startEditing = (event) => {
    stop(event)
    setDraft(value || currentTimeHHMM())
    setError('')
    setEditing(true)
  }

  const save = async (nextValue) => {
    if (nextValue && !TIME_PATTERN.test(nextValue)) {
      setError('Saat SS:DD biçiminde olmalı.')
      return
    }
    setSaving(true)
    setError('')
    try {
      await onSave(task, nextValue || null)
      setEditing(false)
    } catch (err) {
      setError(err?.message || 'Kaydedilemedi.')
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    return (
      <div
        className="flex w-full flex-col gap-1"
        onClick={stop}
        onKeyDown={stop}
        role="group"
        aria-label="Başlangıç saati"
      >
        {/* Aksiyon sütunu dar (≈156px): saat alanı tam genişlikte, butonlar alt satırda —
            aynı satıra konunca tarayıcının saat kontrolü kırpılıyordu. */}
        <input
          type="time"
          value={draft}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save(draft)
            if (event.key === 'Escape') setEditing(false)
          }}
          aria-label="Başlangıç saati"
          className="h-9 w-full min-w-0 rounded-[10px] border border-panel-border bg-panel-surface px-2 text-center text-sm tabular-nums text-panel-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-student-theme-primary"
        />
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => save(draft)}
            disabled={saving}
            aria-label="Başlangıç saatini kaydet"
            className="flex h-8 flex-1 items-center justify-center gap-1 rounded-[10px] bg-student-theme-primary text-xs font-semibold text-student-theme-button-text hover:bg-student-theme-hover disabled:opacity-60"
          >
            {saving ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
            Kaydet
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            disabled={saving}
            aria-label="Vazgeç"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-panel-border text-panel-text-muted hover:bg-panel-surface-soft"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
        {value ? (
          <button
            type="button"
            onClick={() => save(null)}
            disabled={saving}
            className="self-start text-[11px] font-semibold text-panel-red underline underline-offset-2"
          >
            Saati sil
          </button>
        ) : null}
        {error ? <span className="text-[11px] text-panel-red">{error}</span> : null}
      </div>
    )
  }

  if (!value && readOnly) return null

  return (
    <button
      type="button"
      onClick={readOnly ? stop : startEditing}
      disabled={readOnly}
      title={value ? 'Başlangıç saati (not) — düzenle' : 'Göreve başladığın saati not et (isteğe bağlı)'}
      className={`inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[12px] border px-2.5 text-[11px] font-semibold transition-colors sm:h-11 sm:px-3 sm:text-xs ${
        value
          ? 'border-transparent bg-panel-surface-soft text-panel-text-muted hover:bg-student-theme-soft'
          : 'border-student-theme-primary/30 bg-panel-surface text-student-theme-text hover:bg-student-theme-soft'
      } disabled:cursor-default disabled:hover:bg-panel-surface-soft`}
    >
      <Clock size={14} aria-hidden="true" />
      {value ? `Başlangıç ${value}` : 'Başlangıç saati'}
      {value && !readOnly ? <Pencil size={11} aria-hidden="true" /> : null}
    </button>
  )
}

import { useEffect, useState } from 'react'
import { Gift, Trash2, X } from 'lucide-react'
import { createGift, deleteGift, getGifts, updateGift, updateGiftClaim } from '../../../services/dailyGiftService'
import { formatDateShort } from '../../../utils/time'

// Velinin Günlük Hediye Kutusu için hediye tanımladığı ekran. Çocuk o günün tüm görevlerini
// tamamlayınca kutu açılır ve buradaki hediyelerden biri gösterilir:
//  - Tarih seçilen hediye yalnızca o gün verilir (önceliklidir).
//  - Tarihsiz hediyeler havuzdur, rastgele seçilir.
//  - "Tek seferlik" hediye bir kez verilince pasife düşer.
//  - Hiç hediye yoksa çocuk sanal bir rozet kazanır.
const EMOJI_OPTIONS = ['🎁', '🍦', '🍕', '🎮', '📺', '🎬', '🧸', '⚽', '🎨', '📚', '🛝', '🍫', '💸', '🌙', '🏆', '⭐']

const EMPTY_FORM = { emoji: '🎁', title: '', description: '', giftDate: '', isRepeatable: true }

function GiftRow({ gift, onToggle, onDelete }) {
  return (
    <li className="flex items-start gap-3 rounded-xl border border-panel-border px-3 py-3">
      <span className="text-2xl leading-none" aria-hidden="true">{gift.emoji}</span>
      <div className="min-w-0 flex-1">
        <p className={`break-words text-sm font-semibold ${gift.isActive ? 'text-panel-text' : 'text-panel-text-muted line-through'}`}>
          {gift.title}
        </p>
        {gift.description ? <p className="mt-0.5 break-words text-xs text-panel-text-muted">{gift.description}</p> : null}
        <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] font-semibold">
          <span className="rounded-full bg-panel-surface-soft px-2 py-0.5 text-panel-text-muted">
            {gift.giftDate ? `Sadece ${formatDateShort(gift.giftDate)}` : 'Havuz (rastgele)'}
          </span>
          <span className="rounded-full bg-panel-surface-soft px-2 py-0.5 text-panel-text-muted">
            {gift.isRepeatable ? 'Tekrar verilebilir' : 'Tek seferlik'}
          </span>
        </div>
      </div>
      <label className="flex shrink-0 items-center gap-1.5 text-xs text-panel-text-muted">
        <input type="checkbox" checked={gift.isActive} onChange={() => onToggle(gift)} />
        Aktif
      </label>
      <button
        type="button"
        onClick={() => onDelete(gift)}
        className="shrink-0 rounded-lg p-1.5 text-panel-text-muted hover:bg-panel-surface-soft hover:text-panel-warm"
        aria-label={`${gift.title} hediyesini sil`}
      >
        <Trash2 size={16} aria-hidden="true" />
      </button>
    </li>
  )
}

export default function GiftManagerModal({ studentId, studentName = '', onClose }) {
  const [gifts, setGifts] = useState(null)
  const [claims, setClaims] = useState([])
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let ignore = false
    getGifts(studentId)
      .then((data) => {
        if (ignore) return
        setGifts(data.gifts)
        setClaims(data.claims || [])
      })
      .catch((err) => {
        if (!ignore) {
          setGifts([])
          setError(err.message)
        }
      })
    return () => {
      ignore = true
    }
  }, [studentId])

  const updateForm = (patch) => setForm((current) => ({ ...current, ...patch }))

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!form.title.trim()) {
      setError('Hediye adı boş olamaz.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const created = await createGift(
        {
          emoji: form.emoji,
          title: form.title,
          description: form.description,
          giftDate: form.giftDate || null,
          isRepeatable: form.isRepeatable,
        },
        studentId,
      )
      setGifts((current) => [created, ...(current || [])])
      setForm(EMPTY_FORM)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = async (gift) => {
    try {
      const updated = await updateGift(gift.id, { isActive: !gift.isActive }, studentId)
      setGifts((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    } catch (err) {
      setError(err.message)
    }
  }

  const handleToggleDelivered = async (claim) => {
    try {
      const updated = await updateGiftClaim(claim.id, { delivered: !claim.deliveredAt }, studentId)
      setClaims((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    } catch (err) {
      setError(err.message)
    }
  }

  const handleDelete = async (gift) => {
    if (!window.confirm(`"${gift.title}" hediyesi silinsin mi?`)) return
    try {
      await deleteGift(gift.id, studentId)
      setGifts((current) => current.filter((item) => item.id !== gift.id))
    } catch (err) {
      setError(err.message)
    }
  }

  const firstName = studentName.trim().split(/\s+/)[0] || 'Çocuğunuz'

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-hidden bg-black/30 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Günlük hediyeler"
    >
      <div className="flex max-h-[92vh] w-full min-w-0 flex-col overflow-hidden rounded-t-3xl border border-panel-border bg-panel-surface shadow-lg sm:max-w-lg sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-panel-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-fuchsia-50 text-fuchsia-600">
              <Gift size={20} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-panel-text">Günlük Hediye Kutusu</h2>
              <p className="text-sm text-panel-text-muted">
                {firstName} günün tüm görevlerini bitirince kutu açılır ve buradan bir hediye çıkar.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-panel-text-muted hover:bg-panel-surface-soft"
            aria-label="Kapat"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <form onSubmit={handleSubmit} className="rounded-2xl bg-panel-surface-soft p-4">
            <p className="text-sm font-semibold text-panel-text">Yeni hediye</p>
            <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Simge">
              {EMOJI_OPTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  role="radio"
                  aria-checked={form.emoji === emoji}
                  onClick={() => updateForm({ emoji })}
                  className={`flex h-9 w-9 items-center justify-center rounded-lg text-xl ${
                    form.emoji === emoji ? 'bg-white ring-2 ring-panel-blue' : 'hover:bg-white'
                  }`}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={form.title}
              maxLength={120}
              onChange={(event) => updateForm({ title: event.target.value })}
              placeholder="Örn. Akşam 30 dk ekstra oyun saati"
              className="mt-3 w-full rounded-xl border border-panel-border bg-white px-3 py-2.5 text-sm text-panel-text"
              aria-label="Hediye adı"
            />
            <textarea
              value={form.description}
              maxLength={500}
              rows={2}
              onChange={(event) => updateForm({ description: event.target.value })}
              placeholder="Çocuğuna kısa bir not (opsiyonel)"
              className="mt-2 w-full resize-none rounded-xl border border-panel-border bg-white px-3 py-2.5 text-sm text-panel-text"
              aria-label="Açıklama"
            />
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="text-xs font-medium text-panel-text-muted">
                Belirli bir gün (opsiyonel)
                <input
                  type="date"
                  value={form.giftDate}
                  onChange={(event) => updateForm({ giftDate: event.target.value })}
                  className="mt-1 w-full rounded-xl border border-panel-border bg-white px-3 py-2 text-sm text-panel-text"
                />
              </label>
              <label className="flex items-center gap-2 self-end pb-2 text-sm text-panel-text">
                <input
                  type="checkbox"
                  checked={!form.isRepeatable}
                  onChange={(event) => updateForm({ isRepeatable: !event.target.checked })}
                />
                Tek seferlik
              </label>
            </div>
            {error ? <p className="mt-2 text-sm text-panel-warm">{error}</p> : null}
            <button
              type="submit"
              disabled={saving}
              className="mt-3 w-full rounded-xl bg-panel-blue px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
            >
              {saving ? 'Ekleniyor…' : 'Hediyeyi Ekle'}
            </button>
          </form>

          <h3 className="mt-5 text-sm font-semibold text-panel-text">Hediyeler</h3>
          {gifts === null ? (
            <p className="mt-2 text-sm text-panel-text-muted">Yükleniyor…</p>
          ) : gifts.length === 0 ? (
            <p className="mt-2 text-sm text-panel-text-muted">
              Henüz hediye eklenmedi. Hediye yoksa {firstName} günü tamamlayınca sanal bir rozet kazanır.
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {gifts.map((gift) => (
                <GiftRow key={gift.id} gift={gift} onToggle={handleToggle} onDelete={handleDelete} />
              ))}
            </ul>
          )}

          {claims.length > 0 ? (
            <>
              <h3 className="mt-5 text-sm font-semibold text-panel-text">Kazanılan hediyeler</h3>
              <p className="mt-0.5 text-xs text-panel-text-muted">
                Gerçek hediyeyi verdiğinizde “Verildi” kutucuğunu işaretleyin; verilmeyenler öne çıkar.
              </p>
              <ul className="mt-2 flex flex-col gap-1.5">
                {claims.map((claim) => {
                  const pending = Boolean(claim.openedAt) && !claim.deliveredAt && claim.source !== 'default'
                  return (
                    <li
                      key={claim.id}
                      className={`flex items-center gap-2 rounded-xl px-2.5 py-2 text-sm text-panel-text ${
                        pending ? 'bg-amber-50 ring-1 ring-amber-200' : ''
                      }`}
                    >
                      <span aria-hidden="true">{claim.emoji}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{claim.title}</span>
                        <span className="block text-xs text-panel-text-muted">
                          {formatDateShort(claim.date)} · {claim.openedAt ? 'kutu açıldı' : 'kutu açılmadı'}
                          {pending ? ' · verilmeyi bekliyor' : ''}
                        </span>
                      </span>
                      {claim.source === 'default' ? (
                        <span className="shrink-0 text-xs text-panel-text-muted">sanal rozet</span>
                      ) : (
                        <label className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-panel-text">
                          <input
                            type="checkbox"
                            checked={Boolean(claim.deliveredAt)}
                            onChange={() => handleToggleDelivered(claim)}
                          />
                          Verildi
                        </label>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}

import { CheckCircle2, Gift } from 'lucide-react'

// Günün hediye kutusu kazanıldığında akışın üstünde kalan kart.
//  - audience 'student': kutu açılmadıysa "Kutuyu Aç", açıldıysa "Hediyeyi Gör" (kutlamayı yeniden açar).
//  - audience 'parent' : bilgi kartı; kutuyu öğrenci kendi panelinde açar, veli yalnızca durumu görür.
export default function DailyGiftCard({ claim, audience = 'student', studentName = '', onShow, onMarkDelivered }) {
  const opened = Boolean(claim.openedAt)
  const firstName = studentName.trim().split(/\s+/)[0] || 'Çocuğunuz'

  let title
  let subtitle
  if (audience === 'parent') {
    title = opened ? `${firstName} hediyesini açtı: ${claim.title}` : `${firstName} bugünün tüm görevlerini tamamladı! 🎉`
    subtitle = opened
      ? claim.deliveredAt
        ? 'Hediye verildi olarak işaretlendi. 💜'
        : claim.source === 'default'
          ? 'Sanal rozet kazandı.'
          : 'Hediyeyi verdiğinizde işaretlemeyi unutmayın.'
      : `Hediye kutusu hazır: ${firstName} kendi panelini açınca kutu onu bekliyor olacak.`
  } else {
    title = opened ? `Bugünün hediyesi: ${claim.title}` : 'Tüm görevlerini tamamladın — hediye kutun seni bekliyor!'
    subtitle = opened ? 'Kutuyu açtın. Tebrikler!' : 'Kutuyu açıp hediyeni görmek için dokun.'
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-fuchsia-200 bg-gradient-to-r from-fuchsia-50 to-amber-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <span className="text-3xl leading-none" aria-hidden="true">{opened ? claim.emoji : '🎁'}</span>
        <div className="min-w-0">
          <p className="text-sm font-bold text-panel-text">{title}</p>
          <p className="text-xs text-panel-text-muted">{subtitle}</p>
        </div>
      </div>
      {audience === 'parent' && opened && claim.source !== 'default' && onMarkDelivered ? (
        claim.deliveredAt ? (
          <span className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-emerald-700">
            <CheckCircle2 size={16} aria-hidden="true" />
            Verildi
          </span>
        ) : (
          <button
            type="button"
            onClick={onMarkDelivered}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-fuchsia-600 px-4 text-sm font-semibold text-white hover:bg-fuchsia-700"
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            Hediyeyi verdim
          </button>
        )
      ) : null}
      {onShow ? (
        <button
          type="button"
          onClick={onShow}
          className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-fuchsia-600 px-4 text-sm font-semibold text-white hover:bg-fuchsia-700"
        >
          <Gift size={16} aria-hidden="true" />
          {opened ? 'Hediyeyi Gör' : 'Kutuyu Aç'}
        </button>
      ) : null}
    </section>
  )
}

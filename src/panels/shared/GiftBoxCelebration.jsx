import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { playCelebrationSound } from '../../utils/celebrationSound'

// Günlük Hediye Kutusu kutlaması. Günün tüm görevleri tamamlanınca ekranın ortasında sallanan
// büyük bir hediye paketi çıkar; arkada havai fişekler patlar, yıldızlar parıldar. Kutuya
// tıklanınca kapak fırlar, ışık saçılır ve velinin hazırladığı hediye (claim) gösterilir.
// Animasyonlar index.css'teki .gift-* sınıflarıyla yapılır; kütüphane gerektirmez.
//
// Props:
//  - claim       : { title, description, emoji, imageUrl, source } — gösterilecek hediye
//  - studentName : mesajda hitap için (opsiyonel)
//  - onOpen      : kutu açılınca çağrılır (sunucuda opened_at işaretlemek için)
//  - onClose     : kapat
//  - initiallyOpen : kutu daha önce açıldıysa doğrudan hediyeyi göster

const FIREWORK_COLORS = ['#f43f5e', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#facc15', '#14b8a6']
const FIREWORK_COUNT = 7
const PARTICLES_PER_FIREWORK = 14
const STAR_COUNT = 18

function random(min, max) {
  return min + Math.random() * (max - min)
}

function buildFireworks() {
  return Array.from({ length: FIREWORK_COUNT }, (_, index) => {
    const color = FIREWORK_COLORS[index % FIREWORK_COLORS.length]
    const radius = random(70, 130)
    return {
      left: `${random(8, 92)}%`,
      top: `${random(6, 55)}%`,
      delay: `${(index * 0.55 + random(0, 0.4)).toFixed(2)}s`,
      particles: Array.from({ length: PARTICLES_PER_FIREWORK }, (_, particleIndex) => {
        const angle = (2 * Math.PI * particleIndex) / PARTICLES_PER_FIREWORK
        return {
          dx: `${(Math.cos(angle) * radius).toFixed(1)}px`,
          dy: `${(Math.sin(angle) * radius).toFixed(1)}px`,
          color: particleIndex % 3 === 0 ? '#ffffff' : color,
        }
      }),
    }
  })
}

function buildStars() {
  return Array.from({ length: STAR_COUNT }, (_, index) => ({
    left: `${random(3, 97)}%`,
    top: `${random(3, 97)}%`,
    size: `${random(0.9, 2).toFixed(2)}rem`,
    delay: `${random(0, 2.4).toFixed(2)}s`,
    char: index % 3 === 0 ? '⭐' : index % 3 === 1 ? '✨' : '🌟',
  }))
}

function GiftBox({ opening }) {
  return (
    <div className={`gift-box relative h-44 w-44 sm:h-52 sm:w-52 ${opening ? 'gift-box--opening' : 'gift-box--wiggle'}`}>
      {/* Gövde */}
      <div className="absolute inset-x-2 bottom-0 top-[30%] rounded-b-2xl bg-gradient-to-br from-rose-500 to-fuchsia-600 shadow-2xl">
        <div className="absolute inset-y-0 left-1/2 w-7 -translate-x-1/2 bg-gradient-to-b from-amber-300 to-yellow-400" />
        <div className="absolute inset-0 rounded-b-2xl bg-[radial-gradient(circle_at_25%_30%,rgba(255,255,255,0.28),transparent_45%)]" />
      </div>
      {/* Kapak + fiyonk */}
      <div className="gift-lid absolute inset-x-0 top-[18%] h-[17%]">
        <div className="absolute inset-0 rounded-xl bg-gradient-to-br from-rose-400 to-fuchsia-500 shadow-lg" />
        <div className="absolute inset-y-0 left-1/2 w-7 -translate-x-1/2 bg-gradient-to-b from-amber-200 to-yellow-400" />
        <div className="absolute -top-[58%] left-1/2 h-12 w-24 -translate-x-1/2">
          <span className="absolute left-0 top-1 h-11 w-12 rotate-[-28deg] rounded-[50%_50%_10%_50%] border-[6px] border-yellow-400 bg-amber-300/40" />
          <span className="absolute right-0 top-1 h-11 w-12 rotate-[28deg] rounded-[50%_50%_50%_10%] border-[6px] border-yellow-400 bg-amber-300/40" />
          <span className="absolute left-1/2 top-5 h-6 w-6 -translate-x-1/2 rounded-full bg-yellow-400 shadow" />
        </div>
      </div>
    </div>
  )
}

function GiftReveal({ claim }) {
  return (
    <div className="gift-reveal flex w-full max-w-sm flex-col items-center rounded-3xl bg-white p-6 text-center shadow-2xl">
      <p className="text-xs font-bold uppercase tracking-wide text-fuchsia-600">Bugünün hediyesi</p>
      {claim.imageUrl ? (
        <img
          src={claim.imageUrl}
          alt={claim.title}
          className="mt-4 max-h-48 w-auto max-w-full rounded-2xl object-contain"
        />
      ) : (
        <div className="gift-reveal-emoji mt-3 text-7xl" aria-hidden="true">
          {claim.emoji || '🎁'}
        </div>
      )}
      <h2 className="mt-4 text-2xl font-extrabold text-slate-900">{claim.title}</h2>
      {claim.description ? <p className="mt-2 text-sm leading-6 text-slate-600">{claim.description}</p> : null}
    </div>
  )
}

export default function GiftBoxCelebration({ claim, studentName = '', onOpen, onClose, initiallyOpen = false }) {
  const [phase, setPhase] = useState(initiallyOpen ? 'revealed' : 'closed')
  const [fireworks] = useState(buildFireworks)
  const [stars] = useState(buildStars)

  useEffect(() => {
    if (!initiallyOpen) playCelebrationSound()
  }, [initiallyOpen])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    if (phase !== 'opening') return undefined
    const timer = window.setTimeout(() => {
      setPhase('revealed')
      playCelebrationSound()
    }, 900)
    return () => window.clearTimeout(timer)
  }, [phase])

  const handleOpen = () => {
    if (phase !== 'closed') return
    setPhase('opening')
    onOpen?.()
  }

  const firstName = studentName.trim().split(/\s+/)[0] || ''

  return (
    <div
      className="gift-overlay fixed inset-0 z-[110] flex items-center justify-center overflow-hidden bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Günlük hediye kutusu"
    >
      {/* Havai fişekler */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        {fireworks.map((firework, index) => (
          <div
            key={index}
            className="absolute"
            style={{ left: firework.left, top: firework.top, '--fw-delay': firework.delay }}
          >
            {firework.particles.map((particle, particleIndex) => (
              <span
                key={particleIndex}
                className="gift-firework-particle absolute h-2 w-2 rounded-full"
                style={{
                  backgroundColor: particle.color,
                  boxShadow: `0 0 8px 2px ${particle.color}`,
                  '--fw-dx': particle.dx,
                  '--fw-dy': particle.dy,
                }}
              />
            ))}
          </div>
        ))}
        {stars.map((star, index) => (
          <span
            key={index}
            className="gift-star absolute select-none"
            style={{ left: star.left, top: star.top, fontSize: star.size, '--star-delay': star.delay }}
          >
            {star.char}
          </span>
        ))}
      </div>

      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
        aria-label="Kapat"
      >
        <X size={20} aria-hidden="true" />
      </button>

      <div className="relative z-[1] flex w-full max-w-md flex-col items-center text-center">
        {phase === 'revealed' ? (
          <>
            <GiftReveal claim={claim} />
            <button
              type="button"
              onClick={onClose}
              className="mt-5 rounded-2xl bg-white px-8 py-3 text-sm font-bold text-fuchsia-700 shadow-lg hover:bg-fuchsia-50"
            >
              Harika, teşekkürler! 💜
            </button>
          </>
        ) : (
          <>
            <h2 className="gift-title text-3xl font-extrabold text-white drop-shadow sm:text-4xl">
              Tebrikler{firstName ? `, ${firstName}` : ''}! 🎉
            </h2>
            <p className="mt-3 max-w-sm text-base font-medium leading-7 text-white/90 sm:text-lg">
              Bugünkü tüm görevlerini tamamladın! Şimdi bu kutuyu aç ve senin için hazırladığımız hediyeyi kap!
            </p>

            <button
              type="button"
              onClick={handleOpen}
              disabled={phase !== 'closed'}
              className="relative mt-8 flex items-center justify-center rounded-3xl p-4 focus:outline-none focus-visible:ring-4 focus-visible:ring-yellow-300"
              aria-label="Hediye kutusunu aç"
            >
              <span className="gift-glow absolute inset-[-30%] rounded-full" aria-hidden="true" />
              {phase === 'opening' ? <span className="gift-burst absolute inset-[-40%] rounded-full" aria-hidden="true" /> : null}
              <GiftBox opening={phase === 'opening'} />
            </button>

            <p className="gift-hint mt-6 text-sm font-semibold text-yellow-200">👆 Açmak için kutuya dokun</p>
          </>
        )}
      </div>
    </div>
  )
}

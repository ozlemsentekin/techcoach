import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { claimDailyGift, getDailyGift, openDailyGift } from '../../services/dailyGiftService'
import { areDailyTasksComplete } from '../../utils/dailyGiftEligibility'

const GiftBoxCelebration = lazy(() => import('./GiftBoxCelebration'))

// Öğrenci panelindeki Günlük Hediye Kutusu. Görev listesini izler:
//  - Günün sayılan görevlerinin hepsi tamamlanınca (öğrenci son görevi bitirdiğinde ya da
//    son görevi veli tamamlamış ve öğrenci paneli sonradan açıldığında) hediye sunucuda ayrılır
//    ve kutu henüz açılmadıysa kutlama ekranı gösterilir.
//  - Kutlama kapatılırsa `claim` dönmeye devam eder; sayfa kendi "Kutuyu Aç" kartını çizebilir.
// Görev güncellemesi birçok farklı yoldan (optik, sayfa girişi, odak ekranı…) geldiği için
// tek tek çağrı noktası yerine `tasks` değişimi izlenir.
const SHOW_DELAY_MS = 700

export default function useDailyGiftCelebration({ tasks, date, studentName = '', enabled = true }) {
  const [claim, setClaim] = useState(null)
  const [claimLoaded, setClaimLoaded] = useState(false)
  const [celebration, setCelebration] = useState(null) // { initiallyOpen }
  const inFlightRef = useRef(false)
  const autoShownRef = useRef(false)

  useEffect(() => {
    if (!enabled) return undefined
    let ignore = false
    getDailyGift(date)
      .then((data) => {
        if (!ignore) setClaim(data.claim)
      })
      .catch(() => {})
      .finally(() => {
        if (!ignore) setClaimLoaded(true)
      })
    return () => {
      ignore = true
    }
  }, [date, enabled])

  useEffect(() => {
    if (!enabled || !claimLoaded || autoShownRef.current || inFlightRef.current) return undefined
    if (claim?.openedAt) return undefined

    // Hediye zaten ayrılmış ama kutu açılmamış (ör. son görevi veli tamamladı) → doğrudan göster.
    if (claim) {
      autoShownRef.current = true
      const timer = window.setTimeout(() => setCelebration({ initiallyOpen: false }), SHOW_DELAY_MS)
      return () => window.clearTimeout(timer)
    }

    if (!areDailyTasksComplete(tasks, date)) return undefined
    inFlightRef.current = true
    autoShownRef.current = true
    claimDailyGift(date)
      .then((created) => {
        setClaim(created)
        if (created && !created.openedAt) {
          window.setTimeout(() => setCelebration({ initiallyOpen: false }), SHOW_DELAY_MS)
        }
      })
      .catch(() => {
        // Sunucu henüz tamamlanmış görmüyorsa (yarış) sonraki güncellemede tekrar denensin.
        autoShownRef.current = false
      })
      .finally(() => {
        inFlightRef.current = false
      })
    return undefined
  }, [tasks, date, claim, claimLoaded, enabled])

  const handleOpen = () => {
    openDailyGift(date)
      .then((opened) => setClaim(opened))
      .catch(() => {})
  }

  const showCelebration = () => {
    if (claim) setCelebration({ initiallyOpen: Boolean(claim.openedAt) })
  }

  const celebrationElement =
    celebration && claim ? (
      <Suspense fallback={null}>
        <GiftBoxCelebration
          claim={claim}
          initiallyOpen={celebration.initiallyOpen}
          studentName={studentName}
          onOpen={handleOpen}
          onClose={() => setCelebration(null)}
        />
      </Suspense>
    ) : null

  return { claim, showCelebration, celebrationElement }
}

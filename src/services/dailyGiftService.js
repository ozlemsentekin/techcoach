import { authRequest } from './authClient'

function withStudentId(path, studentId) {
  if (!studentId) return path
  return `${path}${path.includes('?') ? '&' : '?'}studentId=${studentId}`
}

/** Velinin çocuğu için tanımladığı hediye havuzu + son açılan günlük hediyeler. */
export async function getGifts(studentId) {
  return authRequest(withStudentId('/api/panel/gifts', studentId), { method: 'GET' })
}

export async function createGift(gift, studentId) {
  const data = await authRequest(withStudentId('/api/panel/gifts', studentId), {
    method: 'POST',
    body: JSON.stringify(gift),
  })
  return data.gift
}

export async function updateGift(giftId, updates, studentId) {
  const data = await authRequest(withStudentId(`/api/panel/gifts/${giftId}`, studentId), {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })
  return data.gift
}

export async function deleteGift(giftId, studentId) {
  await authRequest(withStudentId(`/api/panel/gifts/${giftId}`, studentId), { method: 'DELETE' })
}

/** Bir hediye kaydı güncellenince yayınlanan olay: aynı kaydı gösteren diğer ekranlar senkron kalsın. */
export const DAILY_GIFT_UPDATED_EVENT = 'tc:daily-gift-updated'

/** Veli: kazanılan hediyeyi gerçekten verdi mi? ("Verildi" işareti) */
export async function updateGiftClaim(claimId, { delivered }, studentId) {
  const data = await authRequest(withStudentId(`/api/panel/gifts/claims/${claimId}`, studentId), {
    method: 'PATCH',
    body: JSON.stringify({ delivered }),
  })
  window.dispatchEvent(new CustomEvent(DAILY_GIFT_UPDATED_EVENT, { detail: { claim: data.claim } }))
  return data.claim
}

/** O günün hediye kaydı (yoksa null) ve sunucunun gördüğü tamamlanma durumu. */
export async function getDailyGift(date, studentId) {
  return authRequest(withStudentId(`/api/panel/daily-gift?date=${date}`, studentId), { method: 'GET' })
}

/** Gün tamamlandıysa günün hediyesini ayırır (idempotent). Tamamlanmadıysa 409 fırlatır. */
export async function claimDailyGift(date, studentId) {
  const data = await authRequest(withStudentId('/api/panel/daily-gift/claim', studentId), {
    method: 'POST',
    body: JSON.stringify({ date }),
  })
  return data.claim
}

/** Kutu açıldı olarak işaretler. */
export async function openDailyGift(date, studentId) {
  const data = await authRequest(withStudentId('/api/panel/daily-gift/open', studentId), {
    method: 'POST',
    body: JSON.stringify({ date }),
  })
  return data.claim
}

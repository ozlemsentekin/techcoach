// Görev tamamlama akışında öğrenci ve veli panelleri arasında paylaşılan yardımcılar.
import { patchTask } from '../../services/taskService'

export const TIMER_STOP_STATUSES = new Set(['tamamlandi', 'kismen-tamamlandi'])

export function buildTimerStopUpdates(task, stoppedAt) {
  if (!task?.timerStartedAt || task.timerStoppedAt) return {}

  const startedMs = new Date(task.timerStartedAt).getTime()
  const stoppedMs = new Date(stoppedAt).getTime()
  const updates = { timerStoppedAt: stoppedAt }

  if (Number.isFinite(startedMs) && Number.isFinite(stoppedMs)) {
    updates.timerElapsedSeconds = Math.max(0, Math.round((stoppedMs - startedMs) / 1000))
  }

  return updates
}

// Süre artık sayaçla tutulmuyor; öğrenci tamamlama sonunda isteğe bağlı olarak dakika girer
// (TaskDurationPrompt). Girilen değer updates.spentMinutes ile gelir ve timer_elapsed_seconds'a
// yazılır. Eski, hâlâ "çalışıyor" görünen sayaçlar (timerStartedAt dolu) tamamlanırken durdurulur.
export function buildCompletionUpdates(task, updates) {
  const { spentMinutes, ...rest } = updates
  const completedAt = rest.completedAt || new Date().toISOString()
  const shouldStopTimer = TIMER_STOP_STATUSES.has(rest.status)

  return {
    ...rest,
    completedAt,
    ...(shouldStopTimer ? buildTimerStopUpdates(task, completedAt) : {}),
    ...buildSpentTimeUpdates(spentMinutes),
  }
}

// Kullanıcının girdiği dakika → timerElapsedSeconds. Boş/geçersiz değer hiçbir şey yazmaz.
export function buildSpentTimeUpdates(spentMinutes) {
  const minutes = Number(spentMinutes)
  if (spentMinutes == null || !Number.isFinite(minutes) || minutes <= 0) return {}
  return { timerElapsedSeconds: Math.round(minutes * 60) }
}

// Tamamlanmış bir göreve sonradan süre yazmak için patch gövdesi.
export function buildSpentTimePatch(task, spentMinutes) {
  return { ...buildTimerStopUpdates(task, new Date().toISOString()), ...buildSpentTimeUpdates(spentMinutes) }
}

// Tamamlama sonunda "kaç dakika sürdü?" sorulan görevler: soru bankası ödevleri (eski 'odev' +
// soru_bankasi kaydı dahil) ve okul ödevleri. Soru her ekranda opsiyoneldir.
export function shouldAskTaskDuration(task) {
  if (!task) return false
  if (task.taskType === 'soru-bankasi-odevi' || task.taskType === 'okul-odevi') return true
  return task.taskType === 'odev' && task.resourceType === 'soru_bankasi'
}

// Görevde daha önce girilmiş süre varsa popup'ı önceden doldurmak için dakika değeri.
export function getSavedSpentMinutes(task) {
  const seconds = Number(task?.timerElapsedSeconds) || 0
  return seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null
}

// Bir görev "Tamamla" denince hangi ekranı açmalı?
//  - 'answer_sheet'   : soru bankası + cevap anahtarı → optik cevap kağıdı
//  - 'question_count' : soru bankası, testi var ama cevap anahtarı yok → tek "kaç soru çözdün" sayısı
//  - 'simple_result'  : soru bankası, kitapta hiç içerik/cevap anahtarı yok ("basit kitap") →
//                       doğru/yanlış/boş sayısı + opsiyonel hata fotoğrafı
//  - 'reading'        : okuma kitabı → sayfa ilerlemesi
//  - 'direct'         : diğer görevler → doğrudan tamamlandı
// (Öğrenci panelindeki TaskListSection.openTask mantığıyla birebir.)
export function resolveCompletionFlow(task) {
  if (task?.resourceType === 'soru_bankasi' && task?.contentMode === 'simple') return 'simple_result'
  if (task?.resourceType === 'soru_bankasi' && Boolean(task?.selectedTestIds?.length)) {
    return task?.hasAnswerKey === false ? 'question_count' : 'answer_sheet'
  }
  if (task?.resourceType === 'okuma_kitabi') return 'reading'
  return 'direct'
}

// 'direct' tipli görevi (mola, spor, serbest zaman, konu çalışması...) tek adımda tamamlar.
export function completeTaskDirect(task, studentId, spentMinutes) {
  return patchTask(task.id, buildCompletionUpdates(task, { status: 'tamamlandi', spentMinutes }), studentId)
}

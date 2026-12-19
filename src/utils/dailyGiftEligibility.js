import { isPrivateLessonTask } from './lessonTasks'

// Günlük Hediye Kutusu için "tamamlanması gereken görev" tanımı. api/src/dailyGifts.js
// NON_COUNTED_TASK_TYPES ile aynı tutulmalı: mola/yemek, serbest zaman/spor gibi aktiviteler ve
// özel dersler sayılmaz; yeniden planlanan görevler de dışarıda kalır.
const NON_COUNTED_TASK_TYPES = new Set([
  'mola', 'dinlenme', 'yemek', 'yemek-dinlenme',
  'serbest-zaman', 'sosyal-aktivite', 'spor', 'sanat-hobi', 'uyku-hazirligi', 'gunluk-rutin',
])

export function isGiftCountedTask(task) {
  if (!task || task.isBacklog || task.isScheduleSlot || task.isSchoolSlot) return false
  if (isPrivateLessonTask(task)) return false
  if (NON_COUNTED_TASK_TYPES.has(task.taskType)) return false
  return task.status !== 'yeniden-planlandi'
}

/** O günün sayılan görevlerinin hepsi tamamlandı mı? (en az bir görev olmalı) */
export function areDailyTasksComplete(tasks, dateISO) {
  const counted = (tasks || []).filter((task) => task.date === dateISO && isGiftCountedTask(task))
  return counted.length > 0 && counted.every((task) => task.status === 'tamamlandi')
}

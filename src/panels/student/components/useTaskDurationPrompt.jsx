import { useCallback, useState } from 'react'
import { getSavedSpentMinutes, shouldAskTaskDuration } from '../../shared/taskCompletion'
import TaskDurationPrompt from './TaskDurationPrompt'

// Promise tabanlı kullanım: `const minutes = await askDuration(task)` — kullanıcı süre girerse
// dakikayı, atlarsa (ya da görev türü süre sorulanlardan değilse) null döner. `durationPrompt`
// elemanı çağıran bileşenin JSX'ine yerleştirilmelidir.
export default function useTaskDurationPrompt() {
  const [pending, setPending] = useState(null)

  const askDuration = useCallback(
    (task) =>
      new Promise((resolve) => {
        if (!shouldAskTaskDuration(task)) {
          resolve(null)
          return
        }
        setPending({ task, resolve })
      }),
    [],
  )

  const durationPrompt = pending ? (
    <TaskDurationPrompt
      initialMinutes={getSavedSpentMinutes(pending.task)}
      onSubmit={(minutes) => {
        pending.resolve(minutes)
        setPending(null)
      }}
      onSkip={() => {
        pending.resolve(null)
        setPending(null)
      }}
    />
  ) : null

  return { askDuration, durationPrompt }
}

import { Sunrise } from 'lucide-react'
import { EmptyState } from '@renderer/components/overview/Overview'

export function FirstRoutineEmptyState({ onCreate }: { onCreate: () => void }): React.JSX.Element {
  return (
    <EmptyState
      icon={Sunrise}
      title="Nothing here yet"
      text="Routines prepare your daily chores before you start the day."
      action="Create your first routine"
      onAction={onCreate}
    />
  )
}

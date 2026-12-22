import { isMonthly, type Weekday } from '@shared/model'
import type { RoutineDefinition } from '@shared/pipeline'

const ORDER: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const NAMES: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun'
}

/**
 * "Weekdays at 08:00", "Every day at 07:30", "Mon, Wed at 09:00",
 * "Monthly on the 1st and 15th at 08:00".
 */
export function scheduleText(definition: Pick<RoutineDefinition, 'schedule'>): string {
  const { schedule } = definition
  if (isMonthly(schedule)) {
    const days = [...new Set(schedule.monthDays)].sort((a, b) => a - b).map(ordinal)
    return `Monthly on the ${listText(days)} at ${schedule.time}`
  }
  const days = ORDER.filter((day) => schedule.days.includes(day))
  const key = days.join(',')
  const when =
    key === ORDER.join(',')
      ? 'Every day'
      : key === 'mon,tue,wed,thu,fri'
        ? 'Weekdays'
        : key === 'sat,sun'
          ? 'Weekends'
          : days.map((day) => NAMES[day]).join(', ')
  return `${when} at ${schedule.time}`
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 23 → "23rd". */
export function ordinal(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th')
  return `${day}${suffix}`
}

/** "a", "a and b", "a, b and c". */
function listText(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** "Today 08:00", "Tomorrow 08:00", or "Mon 9 Nov, 08:00". */
export function whenText(iso: string, now: Date): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const dayStart = (d: Date): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((dayStart(date) - dayStart(now)) / 86_400_000)
  if (days === 0) return `Today ${time}`
  if (days === 1) return `Tomorrow ${time}`
  const day = date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
  return `${day}, ${time}`
}

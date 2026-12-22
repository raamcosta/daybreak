import { useState } from 'react'
import { ExternalLink, TriangleAlert } from 'lucide-react'
import type { Report } from '@shared/pipeline'
import { Button } from '@renderer/components/ui/button'
import { Textarea } from '@renderer/components/ui/textarea'
import { MarkdownPreview } from '@renderer/features/blocks'
import { openTarget } from '@renderer/lib/openTarget'

export interface ReportViewProps {
  report: Report
  /** Read-only: the note I left, and no buttons. */
  feedback?: string
  readOnly?: boolean
  onDone?: (feedback: string | undefined) => void
  onDismiss?: () => void
  busy?: boolean
}

/** What a run did and what it changed in the world, with my note on how it could be better. */
export function ReportView({
  report,
  feedback,
  readOnly,
  onDone,
  onDismiss,
  busy
}: ReportViewProps): React.JSX.Element {
  const [note, setNote] = useState('')

  return (
    <section aria-label="Report" className="space-y-4">
      {report.summary && <MarkdownPreview text={report.summary} onOpen={openTarget} />}

      {report.warnings.length > 0 && (
        <ul aria-label="Warnings" className="space-y-1">
          {report.warnings.map((warning) => (
            <li
              key={warning}
              className="flex items-start gap-1.5 rounded-md border border-warning/30 bg-warning-tint px-2.5 py-1.5 text-sm text-warning"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span className="select-text">{warning}</span>
            </li>
          ))}
        </ul>
      )}

      <section aria-label="What changed" className="space-y-1.5">
        <h3 className="text-base font-bold">What changed</h3>
        {report.changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">No changes.</p>
        ) : (
          <ul className="space-y-1">
            {report.changes.map((change, index) => (
              <li
                key={`${change.stepId}-${index}`}
                aria-label={change.what}
                className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold">{change.what}</p>
                  <p className="text-xs text-muted-foreground select-text">{change.where}</p>
                </div>
                {change.link && (
                  <Button
                    variant="ghost"
                    size="sm"
                    title={change.link}
                    onClick={() => change.link && openTarget({ kind: 'url', url: change.link })}
                  >
                    <ExternalLink />
                    Open
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {report.shown.map((output) => (
        <section
          key={output.stepId}
          aria-label={`Output of ${output.stepId}`}
          className="space-y-1"
        >
          <h3 className="text-xs font-medium text-muted-foreground">Output of {output.stepId}</h3>
          <MarkdownPreview text={output.text} onOpen={openTarget} />
        </section>
      ))}

      {readOnly ? (
        feedback?.trim() && (
          <section aria-label="What could be better" className="space-y-1">
            <h3 className="text-xs font-medium text-muted-foreground">What could be better?</h3>
            <p className="text-sm whitespace-pre-wrap select-text">{feedback}</p>
          </section>
        )
      ) : (
        <div className="sticky bottom-0 space-y-2 border-t bg-background py-2">
          <Textarea
            aria-label="What could be better?"
            placeholder="What could be better? (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-14 text-sm"
          />
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" onClick={onDismiss} disabled={busy}>
              Dismiss
            </Button>
            <Button onClick={() => onDone?.(note.trim() || undefined)} disabled={busy}>
              Done
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

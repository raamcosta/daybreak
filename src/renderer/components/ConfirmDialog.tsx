import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  description: string
  /** The button that goes on, e.g. "Discard changes". */
  confirm: string
  /** The button that keeps things as they are. */
  cancel: string
  onConfirm: () => void
  onCancel: () => void
}

/** Asks before something I can't undo. */
export function ConfirmDialog(props: ConfirmDialogProps): React.JSX.Element {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onCancel()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={props.onCancel}>
            {props.cancel}
          </Button>
          <Button variant="destructive" onClick={props.onConfirm}>
            {props.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

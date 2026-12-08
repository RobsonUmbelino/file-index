import type { ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { Button } from './button'

export function Dialog({ title, description, children, onClose }: {
  title: string; description: string; children: ReactNode; onClose: () => void
}) {
  return <DialogPrimitive.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="dialog-overlay" />
      <DialogPrimitive.Content className="dialog-content">
        <DialogPrimitive.Title className="dialog-title">{title}</DialogPrimitive.Title>
        <DialogPrimitive.Description className="dialog-description">{description}</DialogPrimitive.Description>
        <DialogPrimitive.Close asChild><Button className="dialog-close" variant="ghost" size="icon" aria-label="Fechar"><X size={19} /></Button></DialogPrimitive.Close>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
}

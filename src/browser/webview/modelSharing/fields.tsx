/** Contract: a labelled field of the sharing dialogs and pages (F-47), and the quiet line under one. */
import { useId, type ReactNode } from 'react'

import { Input } from '@/components/ui/input'

export function NameField({
  label,
  hint,
  value,
  onChange,
  problem,
  placeholder,
  maxLength,
  onBlur,
  testId,
}: {
  label: string
  hint: string
  value: string
  onChange: (value: string) => void
  problem: string | null
  placeholder?: string
  maxLength?: number
  onBlur?: () => void
  testId: string
}) {
  const id = useId()
  return (
    <Field id={id} label={label}>
      <Input
        id={id}
        value={value}
        autoComplete="off"
        placeholder={placeholder}
        maxLength={maxLength}
        onBlur={onBlur}
        onChange={event => onChange(event.target.value)}
        aria-invalid={problem !== null}
        aria-describedby={`${id}-hint`}
        data-testid={testId}
      />
      {problem ? (
        <p id={`${id}-hint`} role="alert" className="text-destructive text-xs">
          {problem}
        </p>
      ) : (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </Field>
  )
}

export function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-sm">
        {label}
      </label>
      {children}
    </div>
  )
}

export const Hint = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-xs">{children}</p>

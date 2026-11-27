import * as React from "react"
import { Minus } from "lucide-react"
import { cn } from "@/lib/utils"

// shadcn's InputOTP, for a page rendered on the server: one real input lies
// over the slots, and the page script in pages.tsx paints its digits into them.
// Until that script runs the input shows as it is, so the form works without it.
function InputOTP({
  length,
  invalid,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"input">, "children"> & { length: number; invalid?: boolean; children: React.ReactNode }) {
  return (
    <div data-slot="input-otp" data-otp className="group/otp relative flex w-fit items-center">
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={length}
        aria-invalid={invalid || undefined}
        className={cn(
          "h-12 w-52 rounded-md border border-input bg-transparent text-center font-mono text-xl tracking-[0.35em] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
          "group-data-[ready]/otp:absolute group-data-[ready]/otp:inset-0 group-data-[ready]/otp:h-full group-data-[ready]/otp:w-full group-data-[ready]/otp:opacity-0",
          className
        )}
        {...props}
      />
      <div aria-hidden className="pointer-events-none hidden items-center gap-2 group-data-[ready]/otp:flex">
        {children}
      </div>
    </div>
  )
}

function InputOTPGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="input-otp-group" className={cn("flex items-center", className)} {...props} />
}

function InputOTPSlot({ invalid, className }: { invalid?: boolean; className?: string }) {
  return (
    <div
      data-slot="input-otp-slot"
      aria-invalid={invalid || undefined}
      className={cn(
        "relative flex h-12 w-11 items-center justify-center border-y border-r border-input text-lg font-medium transition-all first:rounded-l-md first:border-l last:rounded-r-md aria-invalid:border-destructive data-[active=true]:z-10 data-[active=true]:border-ring data-[active=true]:ring-[3px] data-[active=true]:ring-ring/50 data-[active=true]:aria-invalid:border-destructive data-[active=true]:aria-invalid:ring-destructive/20 dark:bg-input/30",
        className
      )}
    >
      <span />
      <div hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="animate-caret-blink h-5 w-px bg-foreground" />
      </div>
    </div>
  )
}

function InputOTPSeparator() {
  return (
    <div data-slot="input-otp-separator" role="separator" className="text-muted-foreground">
      <Minus className="size-4" />
    </div>
  )
}

export { InputOTP, InputOTPGroup, InputOTPSlot, InputOTPSeparator }

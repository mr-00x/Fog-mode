import * as React from 'react';
import * as SliderPrimitive from '@radix-ui/react-slider';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-card border border-[hsl(var(--border))] bg-surface',
        className,
      )}
      {...props}
    />
  );
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', ...props }, ref) => {
    const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
      primary:
        'bg-accent text-[hsl(var(--accent-foreground))] font-medium border border-accent hover:opacity-85',
      secondary:
        'bg-transparent text-text border border-[hsl(var(--control-border))] hover:bg-[hsl(var(--border)/0.6)]',
      ghost: 'text-muted hover:text-text hover:bg-[hsl(var(--border)/0.5)]',
      danger: 'bg-transparent text-missed border border-missed/60 hover:bg-missed/10',
    };
    return (
      <button
        ref={ref}
        className={cn(
          'inline-flex items-center justify-center gap-2 rounded-control px-4 py-2.5 min-h-[44px] text-sm transition disabled:opacity-50 disabled:pointer-events-none',
          variants[variant],
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export function Badge({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[3px] border px-1.5 py-px text-xs font-medium',
        className,
      )}
      {...props}
    />
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-control bg-[hsl(var(--border)/0.5)]', className)} />;
}

export const Slider = React.forwardRef<
  React.ElementRef<typeof SliderPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SliderPrimitive.Root
    ref={ref}
    className={cn('relative flex w-full touch-none select-none items-center py-2 min-h-[44px]', className)}
    {...props}
  >
    <SliderPrimitive.Track className="relative h-1 w-full grow overflow-hidden rounded-[1px] bg-[hsl(var(--border))]">
      <SliderPrimitive.Range className="absolute h-full bg-accent" />
    </SliderPrimitive.Track>
    <SliderPrimitive.Thumb aria-label={props["aria-label"]} aria-labelledby={props["aria-labelledby"]} className="relative block h-5 w-3 rounded-[2px] border border-accent bg-accent transition-colors after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--surface))]" />
  </SliderPrimitive.Root>
));
Slider.displayName = 'Slider';

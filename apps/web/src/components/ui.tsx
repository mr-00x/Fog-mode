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
        'bg-accent text-[hsl(var(--accent-foreground))] font-semibold hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
      secondary:
        'bg-[hsl(var(--border)/0.45)] text-text border border-[hsl(var(--border))] hover:bg-[hsl(var(--border)/0.75)]',
      ghost: 'text-muted hover:text-text hover:bg-[hsl(var(--border)/0.35)]',
      danger: 'bg-missed/15 text-missed border border-missed/35 hover:bg-missed/25',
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
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium',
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
    <SliderPrimitive.Track className="relative h-2 w-full grow overflow-hidden rounded-full bg-[hsl(var(--border))]">
      <SliderPrimitive.Range className="absolute h-full bg-accent" />
    </SliderPrimitive.Track>
    <SliderPrimitive.Thumb aria-label={props["aria-label"]} aria-labelledby={props["aria-labelledby"]} className="block h-5 w-5 rounded-full border-2 border-accent bg-surface shadow transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" />
  </SliderPrimitive.Root>
));
Slider.displayName = 'Slider';

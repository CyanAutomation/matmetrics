import * as React from 'react';

import { cn } from '@/lib/utils';

type ScrollRegionProps = Omit<
  React.HTMLAttributes<HTMLDivElement>,
  'aria-label' | 'role' | 'tabIndex'
> & {
  label: string;
  orientation?: 'horizontal' | 'vertical' | 'both';
};

const orientationClassNames = {
  horizontal: 'overflow-x-auto',
  vertical: 'overflow-y-auto',
  both: 'overflow-auto',
} as const;

const ScrollRegion = React.forwardRef<HTMLDivElement, ScrollRegionProps>(
  ({ className, label, orientation = 'horizontal', ...props }, ref) => (
    <div
      {...props}
      ref={ref}
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn(
        'relative w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        orientationClassNames[orientation],
        className
      )}
    />
  )
);
ScrollRegion.displayName = 'ScrollRegion';

export { ScrollRegion };
export type { ScrollRegionProps };

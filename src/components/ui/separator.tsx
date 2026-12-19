'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';

type Orientation = 'horizontal' | 'vertical';

type SeparatorProps = React.ComponentPropsWithoutRef<'div'> & {
  decorative?: boolean;
  orientation?: Orientation;
};

const Separator = React.forwardRef<
  HTMLDivElement,
  SeparatorProps
>(
  (
    { className, orientation = 'horizontal', decorative = true, ...props },
    ref
  ) => {
    const resolvedOrientation =
      orientation === 'vertical' ? 'vertical' : 'horizontal';
    const semanticProps: Pick<
      React.HTMLAttributes<HTMLDivElement>,
      'role' | 'aria-orientation'
    > = decorative
      ? { role: 'none' }
      : {
          role: 'separator',
          'aria-orientation':
            resolvedOrientation === 'vertical' ? 'vertical' : undefined,
        };

    return (
      <div
        ref={ref}
        data-orientation={resolvedOrientation}
        {...semanticProps}
        className={cn(
          'shrink-0 bg-[hsl(var(--border)/0.15)]',
          resolvedOrientation === 'horizontal'
            ? 'h-[1px] w-full'
            : 'h-full w-[1px]',
          className
        )}
        {...props}
      />
    );
  }
);
Separator.displayName = 'Separator';

export { Separator };

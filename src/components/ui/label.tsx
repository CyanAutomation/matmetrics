'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';

const labelClassName =
  'text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70';

const Label = React.forwardRef<
  HTMLLabelElement,
  React.ComponentPropsWithoutRef<'label'>
>(({ className, ...props }, ref) => (
  <label
    ref={ref}
    className={cn(labelClassName, className)}
    {...props}
  />
));
Label.displayName = 'Label';

export { Label };

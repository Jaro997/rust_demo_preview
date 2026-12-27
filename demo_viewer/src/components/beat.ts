import { useEffect, useState } from 'react';

/** Draws the component again after each `ms`, for values that nobody announces, such as
 * the place of the camera. */
export function useBeat(ms: number): void {
  const [, setBeat] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setBeat(beat => beat + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
}

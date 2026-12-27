import { useEffect } from 'react';

/**
 * Tracks cursor position across `.glass-surface` elements to drive the subtle
 * specular radial highlight (`--mx`, `--my`, `--gl`), matching the prototype.
 */
export function useGlassPointerHighlight() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const surface = target.closest<HTMLElement>('.glass-surface');
      if (!surface) return;
      const rect = surface.getBoundingClientRect();
      surface.style.setProperty('--mx', `${event.clientX - rect.left}px`);
      surface.style.setProperty('--my', `${event.clientY - rect.top}px`);
      surface.style.setProperty('--gl', '1');
    };

    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const surface = target.closest<HTMLElement>('.glass-surface');
      if (!surface) return;
      const related = event.relatedTarget;
      if (related instanceof Node && surface.contains(related)) return;
      surface.style.setProperty('--gl', '0');
    };

    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerout', onPointerOut, true);
    return () => {
      document.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('pointerout', onPointerOut, true);
    };
  }, []);
}

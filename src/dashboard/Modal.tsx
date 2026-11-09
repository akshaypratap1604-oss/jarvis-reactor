import { useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useDialogFocus } from './hooks';

type Props = { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode; /** Extra class on the dialog (size variants). */ className?: string };

/** Centered dialog in the dashboard style: Esc / backdrop click close it, focus stays inside. */
export default function Modal({ title, onClose, children, wide = false, footer, className = '' }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(true, ref, onClose);
  return (
    <div className="dp-layer dp-layer--center">
      <div className="dp-backdrop" onClick={onClose} aria-hidden="true" />
      <div ref={ref} className={`dp-modal2 ${wide ? 'dp-modal2--wide' : ''} ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="dp-modal2__head">
          <h2 className="dp-modal2__title">{title}</h2>
          <button type="button" className="dp-icon-btn dp-icon-btn--sm" aria-label="Close" onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        <div className="dp-modal2__body dp-cyan-scroll">{children}</div>
        {footer ? <footer className="dp-modal2__foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

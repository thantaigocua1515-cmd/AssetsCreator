import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { frameCanvas } from './project';

export function IconButton({ icon: Icon, label, active, size = 17, className = '', ...props }) {
  return <button type="button" className={`icon-btn ${active ? 'active' : ''} ${className}`} aria-label={label} title={label} {...props}><Icon size={size} strokeWidth={1.7} /></button>;
}

export function Thumb({ project, index, className = '' }) {
  const canvas = useRef(null);
  useLayoutEffect(() => { frameCanvas(project, index, canvas.current); }, [project, index]);
  return <canvas ref={canvas} className={className} aria-label={`Sprite frame ${index + 1}`} />;
}

export function Modal({ title, children, onClose, className = '' }) {
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className={`dialog ${className}`} onCancel={onClose} onClick={event => { if (event.target === dialog.current) onClose(); }}>
    <div className="dialog-content">
      <div className="dialog-title"><h2>{title}</h2><IconButton icon={X} label="Close" onClick={onClose} /></div>
      {children}
    </div>
  </dialog>;
}

export function Range({ label, value, min, max, step = 1, format = value => value, onChange }) {
  const id = useId();
  return <div className="range-control">
    <span><label htmlFor={id}>{label}</label><output htmlFor={id}>{format(value)}</output></span>
    <input id={id} type="range" min={min} max={max} step={step} value={value} style={{ '--progress': `${(value - min)/(max - min)*100}%` }} onChange={e => onChange(Number(e.target.value))} />
  </div>;
}

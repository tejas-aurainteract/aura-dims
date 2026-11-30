/**
 * Aura DIMS - Accessible Enterprise Confirmation & Alert Modal
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Provides a standardized dialog replacing native window.confirm and window.alert
 * with contextual iconography, action loading state, and accessible keyboard dismissal.
 */

import React, { useEffect } from 'react';
import {
  AlertTriangle,
  AlertCircle,
  Info,
  CheckCircle2,
  X,
  Loader2,
} from 'lucide-react';

export type ConfirmationVariant = 'danger' | 'warning' | 'info' | 'success';

export interface ConfirmationModalProps {
  isOpen: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmationVariant;
  isAlertOnly?: boolean;
  isLoading?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export const ConfirmationModal: React.FC<ConfirmationModalProps> = ({
  isOpen,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  variant = 'danger',
  isAlertOnly = false,
  isLoading = false,
  onConfirm,
  onClose,
}) => {
  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onClose]);

  if (!isOpen) return null;

  const defaultConfirmLabel = isAlertOnly ? 'Understood' : 'Confirm';
  const effectiveConfirmLabel = confirmLabel || defaultConfirmLabel;

  const iconConfig = {
    danger: {
      icon: AlertCircle,
      iconClass: 'text-rose-600',
      bgClass: 'bg-rose-50 border-rose-200',
      btnClass: 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs',
    },
    warning: {
      icon: AlertTriangle,
      iconClass: 'text-amber-600',
      bgClass: 'bg-amber-50 border-amber-200',
      btnClass: 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs',
    },
    info: {
      icon: Info,
      iconClass: 'text-teal-600',
      bgClass: 'bg-teal-50 border-teal-200',
      btnClass: 'bg-teal-600 hover:bg-teal-700 text-white shadow-xs',
    },
    success: {
      icon: CheckCircle2,
      iconClass: 'text-emerald-600',
      bgClass: 'bg-emerald-50 border-emerald-200',
      btnClass: 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs',
    },
  }[variant];

  const IconComponent = iconConfig.icon;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in duration-150 select-none"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) {
          onClose();
        }
      }}
    >
      <div className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl p-6 space-y-4 animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className={`p-2.5 rounded-xl border ${iconConfig.bgClass}`}>
              <IconComponent className={`h-5 w-5 ${iconConfig.iconClass}`} />
            </div>
            <h3 className="text-sm font-bold text-slate-900 leading-snug">{title}</h3>
          </div>
          {!isLoading && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Message body */}
        <div className="text-xs text-slate-600 leading-relaxed space-y-2 whitespace-pre-line">
          {typeof message === 'string' ? <p>{message}</p> : message}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          {!isAlertOnly && (
            <button
              type="button"
              disabled={isLoading}
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="button"
            disabled={isLoading}
            onClick={onConfirm}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl transition-colors disabled:opacity-50 ${iconConfig.btnClass}`}
          >
            {isLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{effectiveConfirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

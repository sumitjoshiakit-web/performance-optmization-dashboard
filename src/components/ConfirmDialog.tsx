import { useState } from 'react';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason?: string) => Promise<void> | void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  busy?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  requireReason = false,
  reasonLabel = 'Audit reason',
  reasonPlaceholder = 'Enter a brief reason (minimum 3 characters)...',
  busy = false,
}: ConfirmDialogProps) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  const handleConfirm = async () => {
    if (requireReason) {
      if (reason.trim().length < 3) {
        setReasonError('Please enter a reason of at least 3 characters.');
        return;
      }
    }
    setReasonError(null);
    await onConfirm(requireReason ? reason.trim() : undefined);
    setReason('');
  };

  const handleClose = () => {
    setReason('');
    setReasonError(null);
    onClose();
  };

  return (
    <Modal open={open} onClose={handleClose} title={title} description={description}>
      <div className="space-y-4">
        {requireReason && (
          <div>
            <label
              htmlFor="confirm-reason-input"
              className="block text-sm font-medium text-neutral-800 mb-1.5"
            >
              {reasonLabel} <span className="text-red-700">*</span>
            </label>
            <textarea
              id="confirm-reason-input"
              rows={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (reasonError) setReasonError(null);
              }}
              placeholder={reasonPlaceholder}
              className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900"
            />
            {reasonError && (
              <p className="mt-1 text-xs text-red-700" role="alert">
                {reasonError}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="min-h-[44px] px-4 rounded-md border border-neutral-300 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className={`min-h-[44px] px-4 rounded-md text-sm font-medium text-white disabled:opacity-50 ${
              destructive
                ? 'bg-red-700 hover:bg-red-800'
                : 'bg-neutral-900 hover:bg-neutral-800'
            }`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

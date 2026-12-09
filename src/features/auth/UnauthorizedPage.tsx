import { Link } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';

export function UnauthorizedPage() {
  return (
    <div className="max-w-lg mx-auto my-12 bg-white border border-neutral-200 rounded-md p-6">
      <div className="flex items-start gap-3">
        <ShieldOff className="h-5 w-5 text-neutral-700 mt-0.5 shrink-0" />
        <div>
          <h1 className="text-base font-semibold text-neutral-900">Access Restricted</h1>
          <p className="mt-1.5 text-sm text-neutral-600 leading-relaxed">
            Your current workspace role does not include permission to access this view. Permissions
            are enforced by the database role definition for your active workspace.
          </p>
          <div className="mt-5">
            <Link
              to="/dashboard"
              className="min-h-[44px] px-4 rounded-md bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 inline-flex items-center"
            >
              Return to Staff Dashboard
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

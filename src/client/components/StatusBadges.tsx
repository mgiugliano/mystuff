import React from 'react';
import {
  AlertTriangle,
  Eye,
  ShieldCheck,
  Tag,
  UserCheck,
  Wrench,
} from 'lucide-react';
import type { ItemRecord } from '../../shared/types';

export const StatusBadges: React.FC<{ item: ItemRecord; compact?: boolean }> = ({
  item,
  compact = false,
}) => {
  const isLowStock =
    item.min_quantity !== null &&
    item.quantity <= item.min_quantity &&
    item.status !== 'disposed';

  let warrantyBadge: { label: string; tone: string } | null = null;
  if (item.warranty_until) {
    const exp = new Date(item.warranty_until);
    if (!Number.isNaN(exp.getTime())) {
      const days = Math.ceil((exp.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
      if (days < 0) {
        if (!compact) {
          warrantyBadge = {
            label: `Warranty expired ${item.warranty_until}`,
            tone: 'bg-slate-800 text-slate-400 border-slate-700',
          };
        }
      } else if (days <= 90) {
        warrantyBadge = {
          label: `Warranty ${days}d left`,
          tone: 'bg-amber-950/80 text-amber-300 border-amber-700/60',
        };
      } else if (!compact) {
        warrantyBadge = {
          label: `Warranty until ${item.warranty_until}`,
          tone: 'bg-emerald-950/70 text-emerald-300 border-emerald-800/60',
        };
      }
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {item.needs_review && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/90 text-amber-300 border border-amber-500/60">
          <Eye className="w-3 h-3" />
          Needs Review
        </span>
      )}
      {item.purchase_price === null && item.estimated_price !== null && (
        <span
          title={item.price_source || 'AI estimated value'}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-950/80 text-teal-300 border border-teal-700/50"
        >
          <Tag className="w-3 h-3" />~{item.estimated_price.toFixed(2)}{' '}
          {item.purchase_currency} est.
        </span>
      )}
      {item.status === 'lent_out' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-purple-950/80 text-purple-300 border border-purple-700/60">
          <UserCheck className="w-3 h-3" />
          Lent{item.loaned_to ? ` to ${item.loaned_to}` : ''}
        </span>
      )}
      {item.status === 'in_use' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-950/80 text-sky-300 border border-sky-700/60">
          In Use
        </span>
      )}
      {item.status === 'in_repair' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-orange-950/80 text-orange-300 border border-orange-700/60">
          <Wrench className="w-3 h-3" />
          In Repair
        </span>
      )}
      {item.status === 'missing' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-rose-950/80 text-rose-300 border border-rose-700/60">
          Missing
        </span>
      )}
      {item.status === 'disposed' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-400 border border-slate-700">
          Disposed
        </span>
      )}
      {isLowStock && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-rose-950/80 text-rose-300 border border-rose-700/60">
          <AlertTriangle className="w-3 h-3" />
          Low ({item.quantity} {item.unit})
        </span>
      )}
      {warrantyBadge && (
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${warrantyBadge.tone}`}
        >
          <ShieldCheck className="w-3 h-3" />
          {warrantyBadge.label}
        </span>
      )}
    </div>
  );
};

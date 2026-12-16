import React from 'react'
import type { LucideIcon } from 'lucide-react'

export interface SegmentedTabItem<T extends string = string> {
  id: T
  label: string
  icon?: LucideIcon
  badge?: string | null
}

export interface SegmentedTabsProps<T extends string = string> {
  items: readonly SegmentedTabItem<T>[]
  activeId: T
  onSelect: (id: T) => void
  disabled?: boolean
  size?: 'sm' | 'md'
}

export function SegmentedTabs<T extends string = string>({
  items,
  activeId,
  onSelect,
  disabled = false,
  size = 'md'
}: SegmentedTabsProps<T>) {
  const containerPad = size === 'sm' ? 'gap-0.5 p-0.5' : 'gap-1 p-1'
  const btnSize = size === 'sm' ? 'h-6 px-2.5 text-[11px] justify-center' : 'h-8 px-3 gap-1.5 text-xs'

  return (
    <div
      className={`flex items-center ${containerPad} bg-app-card-inner border border-app-card-inner-border rounded-lg shrink-0`}
    >
      {items.map((item) => {
        const Icon = item.icon
        const isActive = activeId === item.id
        return (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(item.id)}
            className={`${btnSize} flex items-center rounded-md font-semibold whitespace-nowrap shrink-0 transition-colors select-none ${
              isActive
                ? 'bg-app-primary text-app-primary-fg shadow-xs font-bold'
                : 'text-app-text-muted hover:text-app-text hover:bg-app-card-inner-hover'
            } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
          >
            {Icon && <Icon className="w-3.5 h-3.5 shrink-0" />}
            <span>{item.label}</span>
            {item.badge && (
              <sup
                className={`ml-0.5 text-[9px] font-bold leading-none px-1 py-0.5 rounded uppercase tracking-wide ${
                  isActive
                    ? 'bg-white/20 text-app-primary-fg'
                    : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {item.badge}
              </sup>
            )}
          </button>
        )
      })}
    </div>
  )
}

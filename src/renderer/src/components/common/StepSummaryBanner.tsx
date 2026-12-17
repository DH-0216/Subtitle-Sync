import React from 'react'

export interface StepSummaryBannerProps {
  icon: React.ReactNode
  title: React.ReactNode
  children: React.ReactNode
}

export const StepSummaryBanner: React.FC<StepSummaryBannerProps> = ({
  icon,
  title,
  children
}) => {
  return (
    <div className="mb-4 p-4 rounded-xl border border-app-card-inner-border bg-app-card-inner flex items-start gap-3">
      <div className="p-2 rounded-lg bg-app-primary text-app-primary-fg shadow-2xs shrink-0">
        {icon}
      </div>
      <div className="text-xs space-y-1">
        <div className="font-bold text-app-text">{title}</div>
        <p className="text-app-text-muted leading-relaxed">{children}</p>
      </div>
    </div>
  )
}
